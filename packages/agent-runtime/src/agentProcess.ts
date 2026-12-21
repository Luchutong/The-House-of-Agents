import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import type { DiscoveredMcpServer, McpVerificationReport } from "@hoa/contracts";
import { buildMcpVerificationReport, scanProjectAutoDiscovery } from "./mcpAudit.js";
import { ensureSessionRuntimeDirs } from "./paths.js";
import { redactSecrets } from "./secrets.js";
import type { AgentLaunchConfig, AuthorizedMcpServer, NativeRequestId, NormalizedAgentEvent } from "./types.js";

// Narrow the untrusted protocol boundary before reading fields from a frame.
export type WireObject = Record<string, unknown>;

export function object(value: unknown): WireObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as WireObject : {};
}

export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function requestId(value: unknown): NativeRequestId | undefined {
  return string(value) ?? number(value);
}

export function message(value: unknown, fallback: string): string {
  return string(value) ?? string(object(value).message) ?? fallback;
}

export function toolOutput(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0 && value.every(item => object(item).type === "text")) {
    return value.map(item => string(object(item).text) ?? "").join("\n");
  }
  return JSON.stringify(value);
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface RunningProcess {
  child: ChildProcessWithoutNullStreams;
  closed: Promise<void>;
  stopping: boolean;
}

export function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export abstract class AgentProcess {
  protected config!: AgentLaunchConfig;
  protected servers: readonly AuthorizedMcpServer[] = [];
  protected nativeSessionId: string | null = null;
  protected isolatedConfigDir: string | null = null;
  protected readonly knownSecrets = new Set<string>();
  readonly #listeners = new Set<(event: NormalizedAgentEvent) => void>();
  readonly #pending = new Map<NativeRequestId, PendingRequest>();
  #running: RunningProcess | undefined;
  #starting = false;
  #stderr = "";

  abstract getMcpStatus(): Promise<DiscoveredMcpServer[]>;
  protected abstract onFrame(frame: WireObject): void;
  protected onProcessExit(): void {}
  protected async activeProjectLayers(): Promise<string[]> { return []; }

  protected async startAgent(
    config: AgentLaunchConfig,
    directory: "codexHome" | "claudeConfig",
    initialize: () => Promise<void>,
  ): Promise<void> {
    if (this.#running || this.#starting) throw new Error("Agent is already running");
    this.#starting = true;
    this.knownSecrets.clear();
    try {
      for (const secret of [config.apiKey, ...(config.knownSecrets ?? [])]) {
        if (secret) this.knownSecrets.add(secret);
      }
      this.servers = config.mcpServers ?? [];
      this.rememberMcpSecrets(this.servers);
      const workspaceRoot = realpathSync.native(config.workspaceRoot);
      if (!statSync(workspaceRoot).isDirectory()) throw new Error("Expected a workspace directory");
      this.config = { ...config, workspaceRoot };
      this.nativeSessionId = null;
      this.isolatedConfigDir = ensureSessionRuntimeDirs(config.hoaHome, config.workspaceId, config.sessionId)[directory];
      const findings = this.scanProject();
      if (!config.allowUnauthorizedProjectMcp && findings.some(finding => !finding.authorized)) {
        const report = this.makeReport(null, findings, []);
        this.emit({ type: "mcp_report", report });
        throw new Error("Unauthorized MCP servers were found in project configuration");
      }
      await initialize();
    } catch (error) {
      await this.stop();
      throw new Error(this.redact(message(error, "Could not start the agent")));
    } finally {
      this.#starting = false;
    }
  }

  protected rememberMcpSecrets(servers: readonly AuthorizedMcpServer[]): void {
    for (const server of servers) {
      for (const secret of Object.values(server.secretEnv ?? {})) {
        if (secret) this.knownSecrets.add(secret);
      }
    }
  }

  protected scanProject() {
    return scanProjectAutoDiscovery(this.config.workspaceRoot, this.servers.map(server => server.name));
  }

  protected makeReport(
    discoveredServers: DiscoveredMcpServer[] | null,
    projectFindings: ReturnType<typeof scanProjectAutoDiscovery>,
    activeProjectLayers: string[],
    auditComplete = true,
  ): McpVerificationReport {
    return buildMcpVerificationReport({
      sessionId: this.config.sessionId,
      workspaceId: this.config.workspaceId,
      configuredServerNames: this.servers.map(server => server.name),
      discoveredServers, projectFindings, activeProjectLayers, auditComplete,
    });
  }

  async getMcpVerificationReport(): Promise<McpVerificationReport> {
    return (await this.#audit()).report;
  }

  protected async verifyMcp(): Promise<void> {
    const { report, allowed } = await this.#audit();
    this.emit({ type: "mcp_report", report });
    if (!allowed) {
      const status = report.verificationStatus === "unauthorized_detected"
        ? "Unauthorized MCP servers or project configuration were detected"
        : "The agent MCP configuration could not be verified";
      throw new Error(status);
    }
  }

  async #audit() {
    const [project, runtime, layers] = await Promise.allSettled([
      Promise.resolve().then(() => this.scanProject()),
      this.getMcpStatus(),
      this.activeProjectLayers(),
    ]);
    const discovered = runtime.status === "fulfilled" ? runtime.value : null;
    const activeLayers = layers.status === "fulfilled" ? layers.value : [];
    const auditComplete = project.status === "fulfilled" && layers.status === "fulfilled";
    const report = this.makeReport(discovered, project.status === "fulfilled" ? project.value : [], activeLayers, auditComplete);
    const allowed = report.verified || (this.config.allowUnauthorizedProjectMcp === true &&
      this.makeReport(discovered, [], activeLayers, auditComplete).verified);
    return { report, allowed };
  }

  protected launch(binary: string, args: string[], env: Record<string, string>): void {
    const child = spawn(binary, args, { cwd: this.config.workspaceRoot, env, detached: true, stdio: "pipe" });
    this.#stderr = "";
    let resolveClosed!: () => void;
    const running = { child, closed: new Promise<void>(resolve => { resolveClosed = resolve; }), stopping: false };
    this.#running = running;

    const stdout = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const stderr = createInterface({ input: child.stderr, crlfDelay: Infinity });
    stdout.on("line", line => {
      if (!line.trim()) return;
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        this.emitError("Invalid JSON from the agent");
        return;
      }
      try {
        this.onFrame(object(frame));
      } catch (error) {
        this.emitError(message(error, "Could not process an agent event"));
      }
    });
    stderr.on("line", line => {
      this.#stderr = this.redact(line);
      this.emit({ type: "stderr", message: this.#stderr });
    });

    child.stdin.on("error", error => {
      if (!running.stopping) this.#failPending(this.redact(error.message));
    });
    child.on("error", error => {
      const detail = this.redact(error.message);
      this.#failPending(detail);
      if (!running.stopping) this.emitError(detail);
    });
    child.once("close", (exitCode, signal) => {
      this.#running = undefined;
      this.#failPending(running.stopping ? "Agent was stopped" : this.#stderr || "Agent exited before replying");
      this.onProcessExit();
      resolveClosed();
      this.emit({ type: "exit", exitCode, signal });
    });
    // The launcher and its MCP children share a process group unless they create a new session.
    child.once("exit", () => {
      if (child.pid) signalGroup(child.pid, "SIGKILL");
    });
  }

  protected async request(id: NativeRequestId, frame: WireObject, label: string): Promise<unknown> {
    if (!this.#running || this.#running.stopping) throw new Error("Agent is not running");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Agent did not respond to ${label}`));
      }, this.config.requestTimeoutMs ?? 30_000);
      this.#pending.set(id, { resolve, reject, timer });
      void this.write(frame).catch(error => this.settleRequest(id, undefined, error));
    });
  }

  protected settleRequest(id: NativeRequestId, result: unknown, error?: unknown): void {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    if (error == null) pending.resolve(result);
    else pending.reject(new Error(this.redact(message(error, "Agent request failed"))));
  }

  #failPending(error: string): void {
    for (const id of this.#pending.keys()) this.settleRequest(id, undefined, error);
  }

  protected async write(frame: WireObject): Promise<void> {
    const running = this.#running;
    if (!running || running.stopping) throw new Error("Agent is not running");
    await new Promise<void>((resolve, reject) => {
      running.child.stdin.write(JSON.stringify(frame) + "\n", error => {
        if (error) reject(new Error(this.redact(error.message)));
        else resolve();
      });
    });
  }

  protected redact(text: string): string {
    return redactSecrets(text, this.knownSecrets);
  }

  protected redactData(value: WireObject): WireObject;
  protected redactData(value: unknown): unknown;
  protected redactData(value: unknown): unknown {
    if (typeof value === "string") return this.redact(value);
    if (Array.isArray(value)) return value.map(item => this.redactData(item));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [this.redact(key), this.redactData(item)]));
    }
    return value;
  }

  protected emitError(error: string, willRetry?: boolean): void {
    this.emit({ type: "error", message: this.redact(error), willRetry });
  }

  protected emit(event: NormalizedAgentEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  protected reportSession(id: string): void {
    if (id === this.nativeSessionId) return;
    this.nativeSessionId = id;
    this.emit({ type: "session", nativeSessionId: id });
  }

  onEvent(listener: (event: NormalizedAgentEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  getPid(): number | null { return this.#running?.child.pid ?? null; }
  getNativeSessionId(): string | null { return this.nativeSessionId; }
  getIsolatedConfigDir(): string | null { return this.isolatedConfigDir; }

  async stop(): Promise<void> {
    const running = this.#running;
    if (!running) return;
    if (running.stopping) return running.closed;
    running.stopping = true;
    this.#failPending("Agent was stopped");
    running.child.stdin.end();
    const pid = running.child.pid;
    if (pid) signalGroup(pid, "SIGTERM");
    const timer = setTimeout(() => {
      if (pid) signalGroup(pid, "SIGKILL");
    }, 1_000);
    try {
      await running.closed;
    } finally {
      clearTimeout(timer);
    }
  }
}

export function validateMcpServers(servers: readonly AuthorizedMcpServer[]): void {
  const names = new Set<string>();
  for (const server of servers) {
    if (!server.name.trim() || names.has(server.name) || server.name.includes("\0")) {
      throw new Error("MCP server names must be unique and non-empty");
    }
    names.add(server.name);
    if (server.transport === "stdio" ? !server.command : !server.url) {
      throw new Error(`MCP server "${server.name}" is missing its command or URL`);
    }
    for (const name of [...Object.keys(server.env ?? {}), ...Object.keys(server.secretEnv ?? {}),
      ...(server.bearerTokenEnvVar ? [server.bearerTokenEnvVar] : [])]) {
      if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error("Invalid MCP environment variable name");
    }
  }
}

export function mcpStatus(status: unknown): DiscoveredMcpServer["status"] {
  switch (status) {
    case "ready":
    case "connected": return "connected";
    case "pending":
    case "connecting":
    case "starting": return "starting";
    case "needs-auth":
    case "authenticationRequired":
    case "cancelled":
    case "failed": return "failed";
    default: return "unknown";
  }
}
