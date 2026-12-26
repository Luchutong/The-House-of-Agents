import { execFile } from "node:child_process";
import type { WslDistro } from "@hoa/contracts";
import {
  decodeWslOutput,
  isWindowsDrivePath,
  normalizeWindowsPathForWslpath,
  parseWslDistroList,
  uncPathToLinuxPath,
} from "./wslPathParsing.js";

export interface WslExecOptions {
  signal?: AbortSignal;
  timeout?: number;
}

export interface WslExecResult {
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number;
}

export type WslExecRunner = (args: string[], options?: WslExecOptions) => Promise<WslExecResult>;

const homeVariables = new Set(["HOA_HOME", "T3CODE_HOME"]);
const withoutHomeOptions = ["-u", "HOA_HOME", "-u", "T3CODE_HOME"];

export function wslHostEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).flatMap(([key, value]) => {
    if (homeVariables.has(key.toUpperCase())) return [];
    if (key.toUpperCase() === "WSLENV") {
      value = value?.split(":").filter((item) => !homeVariables.has(item.split("/")[0]!.toUpperCase())).join(":");
    }
    return [[key, value]];
  }));
}

export const runWsl: WslExecRunner = (args, options) => new Promise((resolve, reject) => {
  execFile("wsl.exe", args, {
    encoding: "buffer",
    env: wslHostEnvironment(),
    windowsHide: true,
    signal: options?.signal,
    timeout: options?.timeout ?? 15_000,
  }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ stdout, stderr, exitCode: typeof error?.code === "number" ? error.code : 0 });
  });
});

export interface LinuxRuntime {
  architecture: string;
  node: string | null;
  nodeVersion: string | null;
  nodeSupported: boolean;
  claude: string | null;
  codex: string | null;
  hoaHome: string;
  homeDir: string;
  path: string;
}

export interface WslServerLaunchOptions {
  distro: string;
  node: string;
  serverEntry: string;
  hoaHome?: string;
  env?: Readonly<Record<string, string>>;
}

export function buildWslServerLaunchArgs(options: WslServerLaunchOptions): string[] {
  const env = Object.entries(options.env ?? {})
    .filter(([name]) => !homeVariables.has(name.toUpperCase()))
    .map(([name, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new TypeError("Invalid environment variable name");
      return `${name}=${value}`;
    });
  if (options.hoaHome !== undefined) {
    if (!options.hoaHome.startsWith("/")) throw new TypeError("Expected a Linux HOA_HOME");
    env.push(`HOA_HOME=${options.hoaHome}`);
  }
  return ["-d", options.distro, "--cd", "~", "--exec", "env", ...withoutHomeOptions,
    ...env, options.node, options.serverEntry, "--bootstrap-fd", "0"];
}

// Use the distro's login environment for PATH. Keep the script fixed and use
// NUL separators so paths with whitespace survive this round-trip.
const runtimeProbe = [
  'PATH="$HOME/.local/bin:$PATH"',
  'printf "\\0hoa-runtime\\0"',
  'printf "%s\\0" "$(uname -m)" "$(command -v node)" "$(node --version 2>/dev/null)"',
  'printf "%s\\0" "$(command -v claude)" "$(command -v codex)" "${HOA_HOME:-$HOME/.house-of-agents}" "$HOME" "$PATH"',
].join("\n");

export class DesktopWslEnvironment {
  constructor(private readonly run: WslExecRunner = runWsl) {}

  async checkWslAvailability(options?: WslExecOptions): Promise<boolean> {
    try {
      return (await this.run(["--status"], options)).exitCode === 0;
    } catch (error) {
      if (options?.signal?.aborted) throw error;
      return false;
    }
  }

  async listDistros(options?: WslExecOptions): Promise<WslDistro[]> {
    return parseWslDistroList(await this.execute(["--list", "--verbose"], options));
  }

  async prewarmDistro(distro: string, options?: WslExecOptions): Promise<void> {
    await this.execute(["-d", distro, "--cd", "~", "--exec", "true"], options);
  }

  async translateWindowsPathToLinux(windowsPath: string, distro: string, options?: WslExecOptions): Promise<string | null> {
    if (!isWindowsDrivePath(windowsPath)) return uncPathToLinuxPath(windowsPath, distro);
    const path = await this.execute(
      ["-d", distro, "--exec", "wslpath", "-u", normalizeWindowsPathForWslpath(windowsPath)], options,
    );
    const translated = path.replace(/\r?\n$/, "");
    return translated.startsWith("/") && !translated.includes("\0") ? translated : null;
  }

  async translateLinuxPathToWindows(linuxPath: string, distro: string, options?: WslExecOptions): Promise<string | null> {
    if (!linuxPath.startsWith("/") || linuxPath.includes("\0")) return null;
    const path = await this.execute(["-d", distro, "--exec", "wslpath", "-w", linuxPath], options);
    const translated = path.replace(/\r?\n$/, "");
    return translated && !translated.includes("\0") ? translated : null;
  }

  async probeLinuxRuntime(distro: string, options?: WslExecOptions): Promise<LinuxRuntime> {
    // This command emits NUL-delimited UTF-8, unlike wsl.exe's own output.
    const args = ["-d", distro, "--cd", "~", "--exec", "env", ...withoutHomeOptions, "/bin/sh", "-lc", runtimeProbe];
    const result = await this.run(args, options);
    this.assertSuccess(result);
    const marker = "\0hoa-runtime\0";
    const output = result.stdout.toString("utf8");
    const start = output.lastIndexOf(marker);
    const [architecture, node, nodeVersion, claude, codex, hoaHome, homeDir, path] =
      start < 0 ? [] : output.slice(start + marker.length).split("\0");
    if (!architecture || !hoaHome?.startsWith("/") || !homeDir?.startsWith("/") || !path) {
      throw new Error("WSL returned incomplete runtime information");
    }
    const major = /^v?(\d+)\.\d+\.\d+/.exec(nodeVersion ?? "")?.[1];
    return {
      architecture, node: node || null, nodeVersion: nodeVersion || null,
      nodeSupported: Boolean(node?.startsWith("/") && major && Number(major) >= 24),
      claude: claude?.startsWith("/") ? claude : null,
      codex: codex?.startsWith("/") ? codex : null,
      hoaHome, homeDir, path,
    };
  }

  buildWslServerLaunchArgs(options: WslServerLaunchOptions): string[] {
    return buildWslServerLaunchArgs(options);
  }

  private async execute(args: string[], options?: WslExecOptions): Promise<string> {
    const result = await this.run(args, options);
    this.assertSuccess(result);
    return decodeWslOutput(result.stdout);
  }

  private assertSuccess(result: WslExecResult): void {
    if (result.exitCode !== 0) {
      const detail = decodeWslOutput(result.stderr).trim();
      throw new Error(`wsl.exe exited with code ${result.exitCode}${detail ? ": " + detail : ""}`);
    }
  }
}
