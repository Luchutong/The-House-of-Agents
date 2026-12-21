import { spawn } from "node:child_process";
import type { LocalEnvironmentBootstrap, WslState } from "@hoa/contracts";
import { LocalBackendProcess, type BackendLaunch, type LocalBackendProcessOptions } from "../LocalBackendProcess.js";
import {
  buildWslServerLaunchArgs,
  DesktopWslEnvironment,
  runWsl,
  wslHostEnvironment,
  type LinuxRuntime,
} from "./DesktopWslEnvironment.js";

export { createReadinessProof, findFreeLoopbackPort, verifyReadinessProof } from "../LocalBackendProcess.js";

type WslSettings = Pick<WslState, "enabled" | "distro" | "wslOnly">;

export interface DesktopWslBackendOptions extends LocalBackendProcessOptions {
  environment?: Pick<DesktopWslEnvironment, "checkWslAvailability" | "listDistros" | "prewarmDistro" |
    "probeLinuxRuntime" | "translateWindowsPathToLinux">;
  settings?: Partial<WslSettings>;
  resolveServerEntry: (distro: string, runtime: LinuxRuntime, signal: AbortSignal) => Promise<string>;
  launch?: (args: string[], distro: string, node: string, launchId: string) => BackendLaunch;
}

// wsl.exe is a Windows launcher. Use a fresh WSL command to signal only the
// Linux backend marked by this launch. Match the complete environment entry.
const stopGuestScript = [
  'const fs = require("node:fs");',
  'const tag = Buffer.from("HOA_DESKTOP_LAUNCH_ID=" + process.argv[1]);',
  'const pids = () => fs.readdirSync("/proc").filter(p => /^\\d+$/.test(p) && +p !== process.pid && (() => {',
  '  try { return fs.readFileSync("/proc/" + p + "/environ").toString().split("\\0").includes(tag.toString()); }',
  '  catch { return false; }',
  '})());',
  'const signal = (kind) => { for (const pid of pids()) {',
  '  try { process.kill(+pid, kind); } catch (error) { if (error.code !== "ESRCH") throw error; }',
  '} };',
  'signal("SIGTERM");',
  'setTimeout(() => signal("SIGKILL"), 750);',
].join("\n");

function launchWsl(args: string[], distro: string, node: string, launchId: string): BackendLaunch {
  const child = spawn("wsl.exe", args, { windowsHide: true, env: wslHostEnvironment(), stdio: "pipe" });
  return {
    child,
    async stopGuest() {
      if (!child.pid) return;
      const result = await runWsl(
        ["-d", distro, "--cd", "~", "--exec", node, "-e", stopGuestScript, launchId],
        { timeout: 4_000 },
      );
      if (result.exitCode !== 0 && child.exitCode === null && child.signalCode === null) {
        throw new Error("Could not stop the desktop backend inside WSL");
      }
    },
  };
}

export class DesktopWslBackend {
  private readonly environment: NonNullable<DesktopWslBackendOptions["environment"]>;
  private readonly process: LocalBackendProcess;
  private settings: WslSettings;
  private state: WslState;
  private runtime: LinuxRuntime | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private startup?: AbortController;
  private epoch = 0;

  constructor(private readonly options: DesktopWslBackendOptions) {
    this.environment = options.environment ?? new DesktopWslEnvironment();
    this.process = new LocalBackendProcess(options);
    this.settings = { enabled: true, distro: null, wslOnly: true, ...options.settings };
    this.state = { ...this.settings, available: false, distros: [], preflightError: null };
  }

  getWslState(): WslState {
    return { ...this.state, distros: this.state.distros.map((distro) => ({ ...distro })) };
  }

  getLinuxRuntime(): LinuxRuntime | null {
    return this.runtime ? { ...this.runtime } : null;
  }

  getLocalEnvironmentBootstraps(): LocalEnvironmentBootstrap[] {
    const bootstrap = this.process.getBootstrap();
    return bootstrap ? [bootstrap] : [];
  }

  setWslBackendEnabled(enabled: boolean): Promise<WslState> {
    return this.reconcile({ enabled });
  }

  setWslDistro(distro: string | null): Promise<WslState> {
    return this.reconcile({ distro });
  }

  setWslOnly(wslOnly: boolean): Promise<WslState> {
    return this.reconcile({ wslOnly });
  }

  reconcile(update: Partial<WslSettings> = {}): Promise<WslState> {
    const epoch = this.epoch;
    if (update.enabled === false || (update.distro !== undefined && update.distro !== this.settings.distro)) {
      this.startup?.abort();
    }
    return this.serialize(async () => {
      if (epoch !== this.epoch) return this.getWslState();
      this.settings = { ...this.settings, ...update };
      const startup = this.startup = new AbortController();
      try {
        await this.applySettings(startup.signal);
      } catch (error) {
        if (!startup.signal.aborted) this.state.preflightError = error instanceof Error ? error.message : String(error);
      } finally {
        this.startup = undefined;
      }
      return this.getWslState();
    });
  }

  stop(): Promise<void> {
    this.epoch++;
    this.startup?.abort();
    return this.serialize(() => this.process.stop());
  }

  async toLocalBackendPath(backendId: string, path: string): Promise<string | null> {
    const active = this.process.getBootstrap();
    if (!active?.runningDistro || active.id !== backendId || !path || path.includes("\0")) return null;
    try {
      const translated = path.startsWith("/") && !path.startsWith("//") ? path
        : await this.environment.translateWindowsPathToLinux(path, active.runningDistro);
      return this.process.getBootstrap()?.bootstrapToken === active.bootstrapToken ? translated : null;
    } catch {
      return null;
    }
  }

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(action);
    this.queue = pending.catch(() => undefined);
    return pending;
  }

  private async applySettings(signal: AbortSignal): Promise<void> {
    const execOptions = { signal };
    const active = this.process.getBootstrap();
    if (!this.settings.enabled || (this.settings.distro !== null &&
        active?.runningDistro?.toLowerCase() !== this.settings.distro.toLowerCase())) {
      await this.process.stop();
      this.runtime = null;
    }
    this.state = { ...this.settings, available: false, distros: [], preflightError: null };
    this.state.available = await this.environment.checkWslAvailability(execOptions);
    const distros = this.state.distros = this.state.available ? await this.environment.listDistros(execOptions) : [];
    signal.throwIfAborted();
    const selected = this.settings.distro !== null
      ? distros.find((candidate) => candidate.name.toLowerCase() === this.settings.distro!.toLowerCase())
      : distros.find((candidate) => candidate.version === 2 && candidate.isDefault)
        ?? distros.find((candidate) => candidate.version === 2);
    this.state.distro = selected?.name ?? this.settings.distro;
    if (!this.settings.enabled) return;
    if (!selected || selected.version !== 2 || selected.name !== active?.runningDistro) {
      await this.process.stop();
      this.runtime = null;
    }
    if (!this.state.available) throw new Error("WSL is unavailable");
    if (!selected || selected.version !== 2) throw new Error("Select an installed WSL2 distribution");
    if (this.process.getBootstrap()) return;

    const distro = selected.name;
    await this.environment.prewarmDistro(distro, execOptions);
    const runtime = this.runtime = await this.environment.probeLinuxRuntime(distro, execOptions);
    signal.throwIfAborted();
    // Agent CLIs are optional for browsing existing workspaces and local history.
    if (!runtime.nodeSupported || !runtime.node) throw new Error(`Install Node.js 24 or later in ${distro}`);
    const node = runtime.node;
    const serverEntry = await this.options.resolveServerEntry(distro, runtime, signal);
    signal.throwIfAborted();
    const id = `wsl:${distro.toLowerCase()}`;
    await this.process.start({ id, label: distro, kind: "wsl", runningDistro: distro }, (launchId) =>
      (this.options.launch ?? launchWsl)(buildWslServerLaunchArgs({
        distro, node, serverEntry, hoaHome: runtime.hoaHome,
        env: { PATH: runtime.path, HOA_DESKTOP_LAUNCH_ID: launchId },
      }), distro, node, launchId),
    signal, (error) => { this.state.preflightError = error.message; });
  }
}
