import { buildSafeChildEnv } from "@hoa/agent-runtime";
import type {
  AgentCliInfo, AgentInstallMethod, AgentMaintenanceState, AgentType, CheckAgentUpdatesInput, EnvironmentHealth, ServerEvent,
} from "@hoa/contracts";
import { spawn } from "node:child_process";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { findExecutable, inspectEnvironmentHealth, probeAgentCli } from "./envInspector.js";
import { invalid, ServerError } from "./errors.js";

const packages: Record<AgentType, string> = { "claude-code": "@anthropic-ai/claude-code", codex: "@openai/codex" };
const claudeInstaller = "curl -fsSL https://claude.ai/install.sh | bash";
const codexInstaller = "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh";
const cacheTtlMs = 60 * 60 * 1_000;
const progressIntervalMs = 400;

interface Command {
  executable: string;
  args: string[];
  display: string;
}

type InstallCapabilities = Required<Pick<AgentCliInfo, "installMethod" | "canUpdate" | "updateCommand" | "installCommand">>;

function command(executable: string, args: string[], display = [executable, ...args].join(" ")): Command {
  return { executable, args, display };
}

function updateCommand(agentType: AgentType, method: AgentInstallMethod, binaryPath: string): Command | null {
  const pkg = packages[agentType] + "@latest";
  switch (method) {
    case "native": return command(binaryPath, ["update"], agentType === "claude-code" ? "claude update" : "codex update");
    case "npm-global": return command("npm", ["install", "-g", pkg]);
    case "pnpm-global": return command("pnpm", ["add", "-g", pkg]);
    case "bun-global": return command("bun", ["add", "-g", pkg]);
    case "yarn-global": return command("yarn", ["global", "add", pkg]);
    case "homebrew": return command("brew", agentType === "claude-code" ? ["upgrade", "--cask", agentType] : ["upgrade", agentType]);
    default: return null;
  }
}

function installCommand(agentType: AgentType, npmAvailable = true): Command {
  if (agentType === "codex" && npmAvailable) return command("npm", ["install", "-g", packages.codex + "@latest"]);
  const script = agentType === "claude-code" ? claudeInstaller : codexInstaller;
  return command("bash", ["-o", "pipefail", "-c", script], script);
}

export function detectAgentInstallCapabilities(
  agentType: AgentType, binaryPath: string | null, realBinaryPath?: string | null,
): InstallCapabilities {
  if (!binaryPath) {
    return { installMethod: "not-installed", canUpdate: false, updateCommand: null, installCommand: installCommand(agentType).display };
  }
  const path = (realBinaryPath ?? binaryPath).replaceAll("\\", "/").toLowerCase();
  const inNodeModules = path.includes("/node_modules/");
  const inAgentPackage = `${path}/`.includes(`/node_modules/${packages[agentType]}/`);
  const brew = /\/(?:opt\/homebrew|home\/linuxbrew|cellar|caskroom)\//.test(path);
  const pnpm = /\/(?:\.pnpm|pnpm|pnpm-global)\//.test(path);
  const bun = path.includes("/.bun/");
  const yarn = path.includes("/yarn/") || path.includes("/.yarn/");
  const native = agentType === "claude-code"
    ? !inAgentPackage && (path.includes("/.local/share/claude/") || path.includes("/claude/versions/") || path.endsWith("/.local/bin/claude.exe"))
    : !inNodeModules && (path.includes("/.codex/") || path.includes("/.local/share/codex/"));
  let method: AgentInstallMethod = "unknown";
  if (native) method = "native";
  else if (brew) method = "homebrew";
  else if (pnpm) method = "pnpm-global";
  else if (bun) method = "bun-global";
  else if (yarn) method = "yarn-global";
  else if (inAgentPackage) method = "npm-global";
  const update = updateCommand(agentType, method, binaryPath);
  return { installMethod: method, canUpdate: !!update, updateCommand: update?.display ?? null, installCommand: null };
}

export function parseSemver(raw: string | null | undefined): [number, number, number] | null {
  const match = raw?.match(/(?<![\w.+-])v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?![\w.])/i);
  if (!match) return null;
  const version: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return version.every(Number.isSafeInteger) ? version : null;
}

export function isVersionNewer(current: string | null | undefined, latest: string | null | undefined): boolean {
  const installed = parseSemver(current);
  const available = parseSemver(latest);
  if (!installed || !available) return false;
  const difference = available[0] - installed[0] || available[1] - installed[1] || available[2] - installed[2];
  return difference > 0;
}

type MaintenanceEvent = Extract<ServerEvent, { type: "agent.maintenance.updated" }>;
type FetchLatestVersion = (pkg: string, signal: AbortSignal) => Promise<string | null>;
type RunCommand = (executable: string, args: readonly string[], options: {
  env: NodeJS.ProcessEnv;
  onLine: (line: string) => void;
}) => Promise<number | null>;

interface AgentMaintenanceOptions {
  hoaHome: string;
  redact: (text: string) => string;
  getRunningSessionsForAgent: (agentType: AgentType) => string[];
  onCliChanged?: (agentType: AgentType) => void;
  fetchLatestVersion?: FetchLatestVersion;
  runCommand?: RunCommand;
}

function idleState(): AgentMaintenanceState {
  return { phase: "idle", action: null, command: null, progressLine: null, recentLogs: [], startedAt: null, finishedAt: null, error: null };
}

const fetchLatestVersion: FetchLatestVersion = async (pkg, signal) => {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`, { signal });
  if (!response.ok) return null;
  const data: unknown = await response.json();
  return data && typeof data === "object" && "version" in data && typeof data.version === "string" ? data.version : null;
};

const runCommand: RunCommand = (executable, args, { env, onLine }) => new Promise((resolve, reject) => {
  const child = spawn(executable, args, { env, cwd: env.HOME, stdio: ["ignore", "pipe", "pipe"] });
  child.once("error", reject);
  child.once("close", (code, signal) => {
    if (signal) reject(new Error(`Command terminated by ${signal}`));
    else resolve(code);
  });
  for (const input of [child.stdout, child.stderr]) {
    createInterface({ input, crlfDelay: Infinity }).on("line", onLine);
  }
});

export class AgentMaintenanceManager {
  private readonly versions = new Map<AgentType, { lastKnown: string | null; checkedAt: number }>();
  private readonly states = new Map<AgentType, AgentMaintenanceState>();
  private readonly checks = new Map<AgentType, Promise<void>>();
  private readonly mutations = new Set<AgentType>();
  private readonly listeners = new Set<(event: MaintenanceEvent) => void>();
  private readonly fetchLatestVersion: FetchLatestVersion;
  private readonly runCommand: RunCommand;

  constructor(private readonly options: AgentMaintenanceOptions) {
    this.fetchLatestVersion = options.fetchLatestVersion ?? fetchLatestVersion;
    this.runCommand = options.runCommand ?? runCommand;
  }

  onEvent(listener: (event: MaintenanceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  isUpdatingOrInstalling(agentType: AgentType): boolean {
    return this.mutations.has(agentType);
  }

  private emit(agent: AgentCliInfo): AgentCliInfo {
    const enriched = this.enrichAgent(agent);
    for (const listener of this.listeners) {
      try { listener({ type: "agent.maintenance.updated", agent: enriched }); } catch { /* Continue maintenance if a subscriber fails. */ }
    }
    return enriched;
  }

  private enrichAgent(agent: AgentCliInfo): AgentCliInfo {
    const capabilities = detectAgentInstallCapabilities(agent.agentType, agent.binaryPath, agent.realBinaryPath);
    if (capabilities.installMethod === "not-installed" && agent.agentType === "codex" && !findExecutable("npm")) {
      capabilities.installCommand = codexInstaller;
    }
    const cache = this.versions.get(agent.agentType);
    const state = this.states.get(agent.agentType) ?? idleState();
    return {
      ...agent, ...capabilities, version: agent.version && this.options.redact(agent.version),
      latestVersion: cache?.lastKnown ?? null, updateAvailable: agent.installed && isVersionNewer(agent.version, cache?.lastKnown),
      latestCheckedAt: cache ? new Date(cache.checkedAt).toISOString() : null,
      maintenance: { ...state, recentLogs: [...state.recentLogs] },
    };
  }

  enrichAgents(agents: AgentCliInfo[]): AgentCliInfo[] {
    return agents.map(agent => this.enrichAgent(agent));
  }

  async health(): Promise<EnvironmentHealth> {
    const health = await inspectEnvironmentHealth(this.options.hoaHome);
    return { ...health, agents: this.enrichAgents(health.agents) };
  }

  async checkUpdates(options: CheckAgentUpdatesInput = {}): Promise<EnvironmentHealth> {
    const health = await inspectEnvironmentHealth(this.options.hoaHome);
    await Promise.all(health.agents.filter(agent => !options.agentType || agent.agentType === options.agentType)
      .map(agent => this.checkAgent(agent, options.force === true)));
    return { ...health, agents: this.enrichAgents(health.agents) };
  }

  private checkAgent(agent: AgentCliInfo, force: boolean): Promise<void> | undefined {
    const { agentType } = agent;
    const pending = this.checks.get(agentType);
    if (pending) return pending;
    const cache = this.versions.get(agentType);
    if (this.mutations.has(agentType) || (!force && cache && Date.now() - cache.checkedAt < cacheTtlMs)) return;

    const task = Promise.resolve().then(async () => {
      const state: AgentMaintenanceState = { ...idleState(), phase: "checking", action: "check", startedAt: new Date().toISOString() };
      this.states.set(agentType, state);
      this.emit(agent);
      let latest: string | null = null;
      try {
        const version = await this.fetchLatestVersion(packages[agentType], AbortSignal.timeout(4_000));
        if (parseSemver(version)) latest = version;
      } catch { /* Retain the last known version if the registry is unavailable. */ }
      const checkedAt = Date.now();
      this.versions.set(agentType, { lastKnown: latest ?? cache?.lastKnown ?? null, checkedAt });
      state.phase = latest ? "succeeded" : "failed";
      state.error = latest ? null : "Could not check the latest CLI version";
      state.finishedAt = new Date(checkedAt).toISOString();
      this.checks.delete(agentType);
      this.emit(agent);
    });
    this.checks.set(agentType, task);
    return task;
  }

  updateAgent(agentType: AgentType): Promise<AgentCliInfo> { return this.maintain(agentType, "update"); }

  installAgent(agentType: AgentType): Promise<AgentCliInfo> { return this.maintain(agentType, "install"); }

  private async maintain(agentType: AgentType, action: "install" | "update"): Promise<AgentCliInfo> {
    if (this.mutations.has(agentType) || this.checks.has(agentType)) {
      throw new ServerError(409, "AGENT_MAINTENANCE_IN_PROGRESS", "CLI maintenance is already in progress for this agent");
    }
    const titles = this.options.getRunningSessionsForAgent(agentType);
    if (titles.length) throw new ServerError(409, "AGENT_BUSY", `Finish running sessions before continuing (${titles.join(", ")})`);

    this.mutations.add(agentType);
    let finalAgent: AgentCliInfo;
    try {
      const agent = await probeAgentCli(agentType, this.options.hoaHome);
      const capabilities = detectAgentInstallCapabilities(agentType, agent.binaryPath, agent.realBinaryPath);
      let invocation: Command;
      if (action === "update") {
        if (!agent.installed || !agent.binaryPath) invalid("Install the agent CLI before updating it");
        const update = updateCommand(agentType, capabilities.installMethod, agent.binaryPath);
        if (!update) invalid("Could not determine how to update this agent CLI");
        invocation = update;
      } else {
        if (agent.installed) invalid("The agent CLI is already installed");
        invocation = installCommand(agentType, agentType === "codex" && !!findExecutable("npm"));
      }
      finalAgent = await this.execute(agent, action, invocation);
    } finally {
      this.mutations.delete(agentType);
    }
    return this.emit(finalAgent);
  }

  private async execute(agent: AgentCliInfo, action: "install" | "update", invocation: Command): Promise<AgentCliInfo> {
    const state: AgentMaintenanceState = {
      ...idleState(), phase: action === "update" ? "updating" : "installing", action,
      command: invocation.display, startedAt: new Date().toISOString(),
    };
    this.states.set(agent.agentType, state);
    const executable = isAbsolute(invocation.executable) ? invocation.executable
      : findExecutable(invocation.executable) ?? invocation.executable;
    const env = buildSafeChildEnv();
    const path = [dirname(process.execPath)];
    if (isAbsolute(executable)) path.push(dirname(executable));
    if (invocation.executable === "pnpm" && env.HOME && agent.binaryPath) {
      const pnpmHome = join(env.HOME, ".local", "share", "pnpm");
      if (dirname(agent.binaryPath) === pnpmHome) {
        env.PNPM_HOME = pnpmHome;
        path.push(pnpmHome);
      }
    }
    env.PATH = [...path, env.PATH].join(delimiter);
    let lastEmit = performance.now();
    let progressTimer: ReturnType<typeof setTimeout> | undefined;
    let acceptingLogs = true;
    const publishProgress = () => {
      progressTimer = undefined;
      lastEmit = performance.now();
      this.emit(agent);
    };
    const onLine = (raw: string) => {
      if (!acceptingLogs || !raw.trim()) return;
      const line = this.options.redact(raw);
      state.recentLogs.push(line);
      if (state.recentLogs.length > 120) state.recentLogs.shift();
      state.progressLine = line;
      if (progressTimer !== undefined) return;
      const delay = progressIntervalMs - (performance.now() - lastEmit);
      if (delay <= 0) publishProgress();
      else progressTimer = setTimeout(publishProgress, Math.ceil(delay));
    };

    this.emit(agent);
    let updated = agent;
    try {
      const exitCode = await this.runCommand(executable, invocation.args, { env, onLine });
      if (exitCode !== 0) throw new Error(exitCode === null ? "Command ended without an exit code" : `Command exited with code ${exitCode}`);
      updated = await probeAgentCli(agent.agentType, this.options.hoaHome);
      this.options.onCliChanged?.(agent.agentType);
      if (!updated.installed || !updated.binaryPath || updated.error || !parseSemver(updated.version)) {
        throw new Error("The command finished, but a usable CLI could not be detected");
      }
      const latest = this.versions.get(agent.agentType)?.lastKnown;
      if (action === "update" && isVersionNewer(updated.version, latest)) {
        throw new Error(`The detected CLI is still older than ${latest}. Check which installation is on PATH.`);
      }
      if (parseSemver(updated.version) && parseSemver(latest) && !isVersionNewer(updated.version, latest)) {
        this.versions.delete(agent.agentType);
      }
      state.phase = "succeeded";
    } catch (error) {
      state.phase = "failed";
      state.error = this.options.redact(error instanceof Error ? error.message : String(error));
    } finally {
      acceptingLogs = false;
      clearTimeout(progressTimer);
      state.finishedAt = new Date().toISOString();
    }
    return updated;
  }
}
