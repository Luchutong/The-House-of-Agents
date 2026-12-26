import { TerminalManager, buildMcpVerificationReport } from "@hoa/agent-runtime";
import type { AgentLaunchConfig, AgentTransport, NativeRequestId, NormalizedAgentEvent } from "@hoa/agent-runtime";
import { normalizeReasoningEffort, resolveModelReasoningProfile } from "@hoa/contracts";
import type * as C from "@hoa/contracts";
import { createHmac } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Duplex, Readable } from "node:stream";
import { setImmediate as nextImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMaintenanceManager, detectAgentInstallCapabilities, isVersionNewer, parseSemver } from "./agentMaintenance.js";
import { SqliteStore } from "./db.js";
import * as envInspector from "./envInspector.js";
import { listWorkspaceFiles, readWorkspaceFileContent, searchWorkspaceFiles } from "./fileBrowser.js";
import { createHttpServer, createRequestHandler } from "./httpServer.js";
import { detectLocalMcpProject, McpServiceManager } from "./mcpServiceManager.js";
import { RuntimeManager, type RuntimeManagerOptions } from "./runtimeManager.js";
import { decideSessionTransition, shouldResetNativeSessionOnFinish } from "./sessionTransitionPolicy.js";
import { discoverSkills } from "./skillScanner.js";

let dir: string;
const managers: RuntimeManager[] = [];

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hoa-server-test-")); });
afterEach(async () => {
  try {
    for (const manager of managers.splice(0)) await manager.shutdown();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dir, { force: true, recursive: true });
  }
});

class MockAgent implements AgentTransport {
  config?: AgentLaunchConfig;
  active = false;
  starts = 0;
  stops = 0;
  interrupts = 0;
  sent: string[] = [];
  reloadedSkills: Array<readonly { slashName: string; skillDir: string }[]> = [];
  hotReloadSupported = true;
  decisions: [NativeRequestId, C.ResolveApprovalInput["decision"], string | undefined][] = [];
  discovered: C.DiscoveredMcpServer[] = [];
  startFailureReport?: C.McpVerificationReport;
  beforeSend?: () => Promise<void>;
  autoCompleteInterrupt = true;
  private listeners = new Set<(event: NormalizedAgentEvent) => void>();

  constructor(readonly pid: number) {}
  async start(config: AgentLaunchConfig) {
    this.config = config;
    this.starts++;
    this.active = true;
    if (this.startFailureReport) {
      this.emit({ type: "mcp_report", report: this.startFailureReport });
      await this.stop();
      throw new Error("Agent startup blocked by MCP verification");
    }
  }
  async sendTurn(text: string) { this.sent.push(text); await this.beforeSend?.(); }
  async interrupt() {
    this.interrupts++;
    if (this.autoCompleteInterrupt && this.active) {
      this.emit({ type: "turn_completed", status: "interrupted" });
    }
  }
  async stop() {
    this.stops++;
    this.active = false;
    this.emit({ type: "exit", exitCode: null, signal: "SIGTERM" });
  }
  async resolveApproval(id: NativeRequestId, decision: C.ResolveApprovalInput["decision"], reason?: string) {
    this.decisions.push([id, decision, reason]);
  }
  async getMcpStatus() { return this.discovered; }
  async reloadSkills(skills: readonly { slashName: string; skillDir: string }[]) {
    this.reloadedSkills.push(skills);
    return this.hotReloadSupported;
  }
  getPid() { return this.active ? this.pid : null; }
  getNativeSessionId() { return this.config?.nativeSessionId ?? `thread-${this.pid}`; }
  getIsolatedConfigDir() { return this.config ? join(this.config.hoaHome, this.config.sessionId) : null; }
  onEvent(listener: (event: NormalizedAgentEvent) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  emit(event: NormalizedAgentEvent) {
    for (const listener of this.listeners) listener(event);
  }
  complete() { this.emit({ type: "turn_completed", status: "completed" }); }
}

class MockTerminals extends TerminalManager {
  entries: C.TerminalSessionInfo[] = [];
  closedIds: string[] = [];
  constructor() { super(); }

  override createTerminal(workspace: Pick<C.Workspace, "id" | "rootPath">, input: C.CreateTerminalInput = {}) {
    const pid = 5000 + this.entries.length + this.closedIds.length;
    const terminal = {
      id: "terminal-" + pid, workspaceId: workspace.id, title: input.title ?? "Terminal", cwd: workspace.rootPath,
      shell: "/bin/bash", pid, alive: true, createdAt: new Date().toISOString(),
    };
    this.entries.push(terminal);
    return terminal;
  }
  override listTerminals(workspaceId?: string) {
    return this.entries.filter(terminal => workspaceId === undefined || terminal.workspaceId === workspaceId);
  }
  override async closeTerminal(id: string) {
    const terminal = this.entries.find(entry => entry.id === id);
    if (!terminal) return null;
    this.closedIds.push(id);
    this.entries = this.entries.filter(entry => entry.id !== id);
    return terminal.pid;
  }
  override async closeWorkspaceTerminals(workspaceId: string) {
    return this.closeList(this.listTerminals(workspaceId));
  }
  override async disposeAll() { return this.closeList(this.entries); }
  private async closeList(items: C.TerminalSessionInfo[]) {
    return (await Promise.all(items.map(terminal => this.closeTerminal(terminal.id)))).filter(pid => pid !== null);
  }
}

function setup(options: RuntimeManagerOptions = {}) {
  const agents: MockAgent[] = [];
  const runtime = new RuntimeManager({
    hoaHome: join(dir, "hoa"),
    interruptGraceMs: 50,
    createTransport: () => {
      const agent = new MockAgent(1000 + agents.length);
      agents.push(agent);
      return agent;
    },
    ...options,
  });
  managers.push(runtime);
  const model = runtime.createModelConnection({
    name: "Model One", baseUrl: "http://127.0.0.1:9177/v1", protocol: "openai-responses",
    modelId: "one", apiKey: "first-private-model-credential",
  });
  const workspace = runtime.createWorkspace({
    name: "One", rootPath: join(dir, "one"), createDirectoryIfMissing: true, defaultModelConnectionId: model.id,
  });
  const session = runtime.createSession({ workspaceId: workspace.id, title: "Conversation" });
  return { runtime, model, workspace, session, agents };
}

function secondModel(runtime: RuntimeManager) {
  return runtime.createModelConnection({
    name: "Model Two", baseUrl: "http://127.0.0.1:9178/v1", protocol: "openai-responses",
    modelId: "two", apiKey: "second-private-model-credential",
  });
}

function requestApproval(agent: MockAgent, nativeRequestId: NativeRequestId) {
  agent.emit({
    type: "approval_request", nativeRequestId, kind: "command", toolName: "shell",
    summary: "Confirm command", details: {}, availableDecisions: ["allow", "deny", "cancel"],
  });
}

function useTestCliHome(): string {
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", join(home, "bin"));
  return home;
}

function writeExecutable(path: string, commands: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${commands}\n`, { mode: 0o755 });
}

describe("Agent CLI installation and versions", () => {
  it.each([
    { agentType: "claude-code", binary: "claude", pkg: "@anthropic-ai/claude-code", native: ".local/share/claude/versions/2.0.0",
      brew: "brew upgrade --cask claude-code", install: "curl -fsSL https://claude.ai/install.sh | bash" },
    { agentType: "codex", binary: "codex", pkg: "@openai/codex", native: ".codex/codex", brew: "brew upgrade codex",
      install: "npm install -g @openai/codex@latest" },
  ] as const)("detects supported install methods for $agentType", ({ agentType, binary, pkg, native, brew, install }) => {
    const binaryPath = `/home/user/.local/bin/${binary}`;
    const cases = [
      [`/home/user/${native}`, "native", `${binary} update`],
      [`/usr/lib/node_modules/${pkg}/bin/${binary}`, "npm-global", `npm install -g ${pkg}@latest`],
      [`/home/user/.local/share/pnpm/global/5/.pnpm/${pkg}/bin/${binary}`, "pnpm-global", `pnpm add -g ${pkg}@latest`],
      [`/home/user/.bun/install/global/node_modules/${pkg}/bin/${binary}`, "bun-global", `bun add -g ${pkg}@latest`],
      [`/home/user/.config/yarn/global/node_modules/${pkg}/bin/${binary}`, "yarn-global", `yarn global add ${pkg}@latest`],
      [`/opt/homebrew/Cellar/${binary}/2.0.0/bin/${binary}`, "homebrew", brew],
      [`/home/user/custom/bin/${binary}`, "unknown", null],
    ];
    for (const [realPath, installMethod, updateCommand] of cases) {
      expect(detectAgentInstallCapabilities(agentType, binaryPath, realPath)).toEqual({
        installMethod, updateCommand, canUpdate: updateCommand !== null, installCommand: null,
      });
    }
    expect(detectAgentInstallCapabilities(agentType, null, null)).toEqual({
      installMethod: "not-installed", canUpdate: false, updateCommand: null, installCommand: install,
    });
  });

  it("distinguishes standalone paths from nested package installs and compares version cores", () => {
    expect(detectAgentInstallCapabilities("claude-code", "/bin/claude", "C:\\Users\\user\\.local\\bin\\claude.exe").installMethod)
      .toBe("native");
    expect(detectAgentInstallCapabilities("claude-code", "/bin/claude", "/a/claude/versions/node_modules/@anthropic-ai/claude-code/cli.js")
      .installMethod).toBe("npm-global");
    expect(detectAgentInstallCapabilities("codex", "/bin/codex", "/a/.codex/node_modules/@openai/codex/bin/codex.js").installMethod)
      .toBe("npm-global");
    expect(parseSemver("Claude Code v2.0.3 (Claude Code)")).toEqual([2, 0, 3]);
    expect(parseSemver("codex-cli 0.102.1-beta.1+build")).toEqual([0, 102, 1]);
    expect(parseSemver("9007199254740992.2.3")).toBeNull();
    expect(isVersionNewer("2.9.9 (Claude Code)", "2.10.0")).toBe(true);
    expect(isVersionNewer("codex-cli 0.102.1-rc.1", "0.102.1")).toBe(false);
    expect(isVersionNewer("0.102.1", "0.101.9")).toBe(false);
    expect(isVersionNewer("not a version", "2.0.0")).toBe(false);
    expect(isVersionNewer("2.0.0", null)).toBe(false);
  });
});

describe("AgentMaintenanceManager", () => {
  it("probes local binaries without registry calls and caches explicit checks for one hour", async () => {
    const home = useTestCliHome();
    const binaryPath = join(home, ".local", "share", "pnpm", "codex");
    const realBinaryPath = join(home, ".local", "share", "pnpm", "global", "5", "node_modules", "@openai", "codex", "bin", "codex.js");
    const localOnly = join(dirname(binaryPath), "hoa-test-local-executable");
    writeExecutable(localOnly, "exit 0");
    expect(envInspector.findExecutable("hoa-test-local-executable")).toBe(localOnly);
    vi.stubEnv("PATH", dirname(binaryPath));
    writeExecutable(realBinaryPath, "printf 'codex-cli 0.90.0\\n'");
    symlinkSync(realBinaryPath, binaryPath);
    const fetchLatestVersion = vi.fn().mockResolvedValueOnce("0.100.0").mockResolvedValueOnce(null).mockResolvedValueOnce("0.101.0");
    const manager = new AgentMaintenanceManager({
      hoaHome: join(dir, "hoa"), redact: value => value, getRunningSessionsForAgent: () => [], fetchLatestVersion,
    });
    const codex = (health: C.EnvironmentHealth) => health.agents.find(agent => agent.agentType === "codex");
    const events: C.AgentCliInfo[] = [];
    manager.onEvent(event => events.push(event.agent));
    expect(codex(await manager.health())).toMatchObject({ binaryPath, realBinaryPath, installMethod: "pnpm-global", latestVersion: null });
    expect(fetchLatestVersion).not.toHaveBeenCalled();
    const options = { agentType: "codex" } as const;
    expect(codex(await manager.checkUpdates(options))).toMatchObject({ latestVersion: "0.100.0", updateAvailable: true });
    expect(fetchLatestVersion).toHaveBeenCalledWith("@openai/codex", expect.any(AbortSignal));
    expect(events.map(agent => agent.maintenance?.phase)).toEqual(["checking", "succeeded"]);
    expect(codex(await manager.health())).toMatchObject({ latestVersion: "0.100.0", updateAvailable: true });
    await manager.checkUpdates(options);
    expect(fetchLatestVersion).toHaveBeenCalledTimes(1);
    expect(codex(await manager.checkUpdates({ ...options, force: true }))).toMatchObject({
      latestVersion: "0.100.0", updateAvailable: true, latestCheckedAt: expect.any(String),
    });
    expect(fetchLatestVersion).toHaveBeenCalledTimes(2);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60 * 60 * 1_000);
    expect(codex(await manager.checkUpdates(options))).toMatchObject({ latestVersion: "0.101.0" });
    expect(fetchLatestVersion).toHaveBeenCalledTimes(3);
  });

  it("rejects updates while sessions for that agent are running", async () => {
    const runCommand = vi.fn();
    const manager = new AgentMaintenanceManager({
      hoaHome: join(dir, "hoa"), redact: value => value, runCommand,
      getRunningSessionsForAgent: agentType => agentType === "codex" ? ["Debugging", "Planning"] : [],
    });
    await expect(manager.updateAgent("codex")).rejects.toMatchObject({
      status: 409, code: "AGENT_BUSY", message: expect.stringContaining("Debugging, Planning"),
    });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("streams redacted progress, locks the agent, and re-probes after an update", async () => {
    const home = useTestCliHome();
    vi.stubEnv("OPENAI_API_KEY", "private-credential");
    const binaryPath = join(home, "bin", "claude");
    const realPath = join(home, ".local", "share", "claude", "versions", "claude");
    writeExecutable(realPath, "printf '1.2.3 (Claude Code)\\n'");
    mkdirSync(dirname(binaryPath));
    symlinkSync(realPath, binaryPath);
    let complete!: (exitCode: number) => void;
    const exit = new Promise<number>(resolve => { complete = resolve; });
    const runCommand = vi.fn<NonNullable<ConstructorParameters<typeof AgentMaintenanceManager>[0]["runCommand"]>>()
      .mockImplementation(async (_, __, { onLine }) => {
        for (let i = 0; i <= 120; i++) onLine(`Line ${i} private-credential`);
        await exit;
        writeExecutable(realPath, "printf '1.3.0 (Claude Code)\\n'");
        return 0;
      });
    const manager = new AgentMaintenanceManager({
      hoaHome: join(dir, "hoa"), redact: value => value.replaceAll("private-credential", "[REDACTED]"),
      getRunningSessionsForAgent: () => [], fetchLatestVersion: async () => "1.3.0", runCommand,
    });
    await manager.checkUpdates({ agentType: "claude-code" });
    const events: C.AgentCliInfo[] = [];
    manager.onEvent(event => events.push(event.agent));
    const updating = manager.updateAgent("claude-code");
    try {
      await expect(manager.installAgent("claude-code")).rejects.toMatchObject({ status: 409, code: "AGENT_MAINTENANCE_IN_PROGRESS" });
      await vi.waitFor(() => expect(events.at(-1)?.maintenance?.progressLine).toBe("Line 120 [REDACTED]"));
      expect(events).toHaveLength(2);
      expect(events[0]?.maintenance?.recentLogs).toEqual([]);
      expect(runCommand).toHaveBeenCalledWith(binaryPath, ["update"], {
        env: expect.objectContaining({ HOME: home }), onLine: expect.any(Function),
      });
      expect(runCommand.mock.calls[0]?.[2].env).not.toHaveProperty("OPENAI_API_KEY");
    } finally {
      complete(0);
      await updating;
    }
    const result = await updating;
    expect(result).toMatchObject({ version: "1.3.0 (Claude Code)", latestVersion: null, updateAvailable: false,
      maintenance: { phase: "succeeded", action: "update", command: "claude update", finishedAt: expect.any(String) } });
    expect(result.maintenance?.recentLogs).toHaveLength(120);
    expect(result.maintenance?.recentLogs[0]).toBe("Line 1 [REDACTED]");
    expect(events.at(-1)).toEqual(result);
  });

  it("returns a failed state with both output streams when a native updater exits unsuccessfully", async () => {
    const home = useTestCliHome();
    const bin = join(home, ".local", "bin", "codex");
    const target = join(home, ".local", "share", "codex", "codex");
    writeExecutable(target, [
      "if [ \"$1\" = --version ]; then printf 'codex-cli 0.99.0\\n'; exit 0; fi",
      "[ \"$#\" -eq 1 ] && [ \"$1\" = update ] || exit 1",
      "printf 'stdout secret\\n'; printf 'stderr secret' >&2; exit 7",
    ].join("\n"));
    mkdirSync(dirname(bin));
    symlinkSync(target, bin);
    const manager = new AgentMaintenanceManager({
      hoaHome: join(dir, "hoa"), redact: value => value.replaceAll("secret", "[REDACTED]"), getRunningSessionsForAgent: () => [],
    });
    const result = await manager.updateAgent("codex");
    expect(result.maintenance).toMatchObject({ phase: "failed", error: "Command exited with code 7" });
    expect(result.maintenance?.recentLogs).toEqual(expect.arrayContaining(["stdout [REDACTED]", "stderr [REDACTED]"]));
  });

  it("reports an unresolved update when the executable on PATH remains outdated", async () => {
    const home = useTestCliHome();
    const bin = join(home, "bin", "claude");
    const target = join(home, ".local", "share", "claude", "versions", "claude");
    writeExecutable(target, "printf '1.2.3 (Claude Code)\n'");
    mkdirSync(dirname(bin));
    symlinkSync(target, bin);
    const manager = new AgentMaintenanceManager({
      hoaHome: join(dir, "hoa"), redact: value => value, getRunningSessionsForAgent: () => [],
      fetchLatestVersion: async () => "1.3.0", runCommand: async () => 0,
    });
    await manager.checkUpdates({ agentType: "claude-code" });
    expect(await manager.updateAgent("claude-code")).toMatchObject({
      updateAvailable: true, maintenance: { phase: "failed", error: expect.stringContaining("1.3.0") },
    });
  });

  it("installs Codex using direct npm arguments and probes the installed executable", async () => {
    const home = useTestCliHome();
    const npm = join(home, "bin", "npm");
    const binaryPath = join(home, "bin", "codex");
    writeExecutable(npm, "exit 0");
    vi.spyOn(envInspector, "probeAgentCli").mockResolvedValueOnce({
      agentType: "codex", installed: false, binaryPath: null, realBinaryPath: null, version: null,
    });
    const runCommand = vi.fn(async () => {
      writeExecutable(binaryPath, "printf 'codex-cli 0.100.0\\n'");
      return 0;
    });
    const manager = new AgentMaintenanceManager({
      hoaHome: join(dir, "hoa"), redact: value => value, getRunningSessionsForAgent: () => [], runCommand,
    });
    expect(await manager.installAgent("codex")).toMatchObject({
      installed: true, binaryPath, version: "codex-cli 0.100.0", maintenance: { phase: "succeeded", action: "install" },
    });
    expect(runCommand).toHaveBeenCalledWith(npm, ["install", "-g", "@openai/codex@latest"], expect.any(Object));
  });
});

describe("SqliteStore", () => {
  it("recovers interrupted state on reopen and preserves history without replay", async () => {
    const { runtime, workspace, session } = setup();
    const waiting = runtime.store.saveSession({
      ...session, status: "waiting_approval", nativeSessionId: "old-thread",
      runtime: { ...session.runtime, processActive: true, pid: 1234, processGeneration: 4 },
    });
    const idle = runtime.createSession({ workspaceId: workspace.id });
    const running = runtime.createSession({ workspaceId: workspace.id, title: "Running" });
    runtime.store.saveSession({ ...running, status: "running" });
    runtime.store.saveMessage({
      id: "partial", sessionId: waiting.id, role: "assistant", status: "streaming", content: "partial history",
      modelConnectionId: null, modelId: null, createdAt: waiting.createdAt, updatedAt: waiting.updatedAt,
      toolCalls: ["pending", "running", "approved", "completed"].map((status, index) => ({
        id: String(index), name: "tool", input: {}, status: status as C.ToolCallRecord["status"],
      })),
    });
    runtime.store.saveApproval({
      id: "pending", sessionId: waiting.id, sessionTitle: waiting.title, workspaceId: workspace.id, workspaceName: workspace.name,
      agentType: waiting.agentType, processGeneration: 4, nativeRequestId: "1", kind: "tool", toolName: "test",
      summary: "Confirm", details: {}, availableDecisions: ["allow"], status: "pending", createdAt: waiting.createdAt, resolvedAt: null,
    });
    await runtime.shutdown();

    const db = new SqliteStore(runtime.hoaHome);
    try {
      db.recoverInterruptedStateOnStartup();
      expect(db.getSession(waiting.id)).toMatchObject({
        status: "idle", interruptedOnRestart: true, nativeSessionId: null,
        runtime: { processActive: false, pid: null, processGeneration: 4 },
      });
      expect(db.getSession(running.id)).toMatchObject({ status: "idle", interruptedOnRestart: true });
      expect(db.getSession(idle.id)).toMatchObject({ status: "idle", interruptedOnRestart: false });
      expect(db.getMessage("partial")).toMatchObject({ status: "interrupted", content: "partial history" });
      expect(db.getMessage("partial")?.toolCalls.map(tool => tool.status))
        .toEqual(["interrupted", "interrupted", "interrupted", "completed"]);
      expect(db.getApproval("pending")).toMatchObject({ status: "expired", resolvedAt: expect.any(String) });
      db.recoverInterruptedStateOnStartup();
      expect(db.listMessages(waiting.id)).toHaveLength(1);
    } finally { db.close(); }
  });
});

describe("file browser", () => {
  it("reads a plain directory, bounds previews, and contains paths and symlinks", () => {
    const root = join(dir, "work");
    const outside = join(dir, "workspace-other");
    mkdirSync(root);
    mkdirSync(outside);
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub", "text"), "ab☀️");
    writeFileSync(join(root, "binary"), Buffer.from([65, 0, 66]));
    writeFileSync(join(outside, "private"), "outside");
    symlinkSync(outside, join(root, "escape"));
    symlinkSync(join(outside, "private"), join(root, "escape-file"));
    symlinkSync(join(root, "sub"), join(root, "local-link"));

    const listing = listWorkspaceFiles(root, "");
    expect(listing.entries.map(entry => entry.name)).toEqual(["local-link", "sub", "binary"]);
    expect(listWorkspaceFiles(root, "local-link").entries[0]?.relativePath).toBe("local-link/text");
    expect(readWorkspaceFileContent(root, "sub/text", 3)).toMatchObject({ content: "ab", truncated: true, binary: false });
    expect(readWorkspaceFileContent(root, "binary")).toMatchObject({ content: "", size: 3, binary: true, truncated: false });
    for (const path of ["../workspace-other/private", "sub/../binary", "escape/private", "escape-file", join(outside, "private")]) {
      expect(() => readWorkspaceFileContent(root, path)).toThrow("Path is outside the workspace");
    }
    expect(() => listWorkspaceFiles(root, "escape")).toThrow("Path is outside the workspace");
  });

  it("searches relative paths, prioritizes basename prefixes, and ignores build directories and symlinks", () => {
    const files = ["src/Server.ts", "src/http-server.ts", "server/index.ts", "src/s-e-r-v-e-r.md", ".git/server.ts",
      "node_modules/server.ts", ".venv/server.ts", "dist/server.ts", "build/server.ts", "__pycache__/server.ts",
      ".next/server.ts", "target/server.ts", "a/b/c/d/e/f/g/server.ts"];
    for (const file of files) {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), "");
    }
    symlinkSync(join(dir, "src"), join(dir, "alias"));
    expect(searchWorkspaceFiles(dir, " SERVER ")).toEqual({
      files: ["src/Server.ts", "src/http-server.ts", "server/index.ts", "src/s-e-r-v-e-r.md"],
    });
    expect(searchWorkspaceFiles(dir, "server", 1)).toEqual({ files: ["src/Server.ts"] });
    expect(searchWorkspaceFiles(dir, "unmatched")).toEqual({ files: [] });
  });
});

describe("McpServiceManager", () => {
  function service(overrides: Partial<C.McpLocalServiceConfig> = {}): C.McpServerDef {
    return {
      id: "local", name: "local", description: "", transport: "stdio", args: [], env: { SERVICE_MODE: "base" },
      secretEnvRefs: {}, createdAt: "", updatedAt: "",
      serviceConfig: { command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], ...overrides },
    };
  }

  it("starts once, redacts and caps logs, restarts, and stops the child", async () => {
    const manager = new McpServiceManager(line => line.replaceAll("callback-private-value", "[HIDDEN]"));
    const events: C.ServerEvent[] = [];
    manager.onEvent(event => events.push(event));
    symlinkSync(process.execPath, join(dir, "local-node"));
    const server = service({ command: "./local-node", cwd: dir,
      env: { SERVICE_MODE: "local", NODE_OPTIONS: "--not-a-real-option" }, args: ["-e", `
      const { writeSync } = require('node:fs');
      writeSync(1, Array.from({ length: 203 }, (_, i) => 'line ' + i + '\\n').join(''));
      writeSync(2, process.cwd() + ' ' + process.env.SERVICE_MODE + ' ' + process.env.LOCAL_TOKEN + ' callback-private-value\\n');
      setInterval(() => {}, 1000);
    `] });
    const secret = "launch-private-credential";
    try {
      const [first, concurrent] = await Promise.all([manager.start(server, { LOCAL_TOKEN: secret }), manager.start(server)]);
      expect(first).toMatchObject({ status: "running", pid: expect.any(Number), startedAt: expect.any(String) });
      expect(concurrent.pid).toBe(first.pid);
      await vi.waitFor(() => expect(events.filter(event => event.type === "mcp.service.log")).toHaveLength(204));
      expect(manager.getRuntime(server.id).recentLogs).toHaveLength(200);
      expect(manager.getRuntime(server.id).recentLogs).not.toContain("line 0");
      expect(events).toContainEqual({ type: "mcp.service.log", mcpServerId: server.id,
        line: `${dir} local [REDACTED] [HIDDEN]` });
      expect(JSON.stringify(events)).not.toContain(secret);
      const restarted = await manager.restart(server, { LOCAL_TOKEN: secret });
      expect(restarted.status).toBe("running");
      expect(restarted.pid).not.toBe(first.pid);
      expect(() => process.kill(first.pid!, 0)).toThrow();
      const stopped = await manager.stop(server.id);
      expect(stopped).toMatchObject({ status: "stopped", pid: null, startedAt: null });
      expect(() => process.kill(restarted.pid!, 0)).toThrow();
      expect(events.filter(event => event.type === "mcp.service.updated").map(event => event.service.status))
        .toEqual(["starting", "running", "stopped", "starting", "running", "stopped"]);
    } finally { await manager.stopAll(); }
  });

  it("waits for an inline Node HTTP service to listen before reporting it running", async context => {
    const probe = createServer();
    const port = await new Promise<number | undefined>((resolve, reject) => {
      probe.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "EPERM" || error.code === "EACCES") resolve(undefined);
        else reject(error);
      });
      probe.listen(0, "127.0.0.1", () => {
        const port = (probe.address() as AddressInfo).port;
        probe.close(error => error ? reject(error) : resolve(port));
      });
    });
    if (port === undefined) { context.skip(); return; }
    const manager = new McpServiceManager();
    const url = `http://127.0.0.1:${port}/mcp`;
    const server = { ...service({ args: ["-e", `
      setTimeout(() => {
        require('node:http').createServer((req, res) => res.end('ready')).listen(${port}, '127.0.0.1', () => {
          require('node:fs').writeSync(1, 'bound\\n');
        });
      }, 500);
    `] }), transport: "http" as const, url };
    try {
      const start = manager.start(server);
      expect(manager.getRuntime(server.id).status).toBe("starting");
      const running = await start;
      expect(running).toMatchObject({ status: "running" });
      await vi.waitFor(() => expect(manager.getRuntime(server.id).recentLogs).toEqual(["bound"]));
      expect(await (await fetch(url)).text()).toBe("ready");
      const restarted = await manager.restart(server);
      expect(restarted).toMatchObject({ status: "running" });
      expect(restarted.pid).not.toBe(running.pid);
      expect(await (await fetch(url)).text()).toBe("ready");
      expect(await manager.stop(server.id)).toMatchObject({ status: "stopped", pid: null });
    } finally { await manager.stopAll(); }
  }, 15000);

  it("reports spawn failures and aborts readiness when the child exits before its port opens", async () => {
    const manager = new McpServiceManager();
    try {
      await expect(manager.start(service({ cwd: join(dir, "missing") }))).rejects.toMatchObject({ code: "INVALID_REQUEST" });
      await expect(manager.start(service({ command: "./not-installed", cwd: dir }))).resolves.toMatchObject({ status: "error", pid: null });
      await expect(manager.start(service({ args: ["-e", "process.exit(7)"], healthUrl: "http://localhost:0/mcp" })))
        .resolves.toMatchObject({ status: "error", pid: null, lastExitCode: 7, lastError: expect.stringContaining("before it was ready") });
      await expect(manager.start(service({ args: ["-e", "setTimeout(() => process.exit(0), 650)"] })))
        .resolves.toMatchObject({ status: "running" });
      await vi.waitFor(() => expect(manager.getRuntime("local")).toMatchObject({ status: "stopped", lastExitCode: 0, pid: null }));
    } finally { await manager.stopAll(); }
  });

  it.skipIf(process.platform === "win32")("stops descendants and escalates when the launcher ignores SIGTERM", async () => {
    const manager = new McpServiceManager();
    const marker = join(dir, "descendant.pid");
    const server = service({ args: ["-e", `
      const { spawn } = require('node:child_process');
      const { writeFileSync } = require('node:fs');
      process.on('SIGTERM', () => {});
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      writeFileSync(process.argv[1], String(child.pid));
      setInterval(() => {}, 1000);
    `, marker] });
    let descendant: number | undefined;
    try {
      const running = await manager.start(server);
      expect(running.status).toBe("running");
      await vi.waitFor(() => { descendant = Number(readFileSync(marker, "utf8")); });
      expect(process.kill(descendant!, 0)).toBe(true);
      expect(await manager.stop(server.id)).toMatchObject({ status: "stopped", pid: null, lastExitCode: null });
      expect(() => process.kill(running.pid!, 0)).toThrow();
      expect(() => process.kill(descendant!, 0)).toThrow();
    } finally {
      await manager.stopAll();
      if (descendant) {
        try { process.kill(descendant, "SIGKILL"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
      }
    }
  }, 15000);
});

describe("detectLocalMcpProject", () => {
  it("detects a Python entry point and Streamable HTTP CLI options", () => {
    const executable = join(dir, ".venv", "bin", "demo-mcp");
    mkdirSync(join(dir, ".venv", "bin"), { recursive: true });
    writeFileSync(executable, "", { mode: 0o755 });
    writeFileSync(join(dir, "pyproject.toml"), `[project]
name = "demo-mcp"
description = 'Python demo'
[project.scripts]
other = "demo.other:main"
demo-mcp = "demo.cli:main"
`);
    writeFileSync(join(dir, "SETUP.md"), "`demo-mcp --transport streamable-http --port 9012 --path /tools`\n");
    expect(detectLocalMcpProject(dir, 8090)).toMatchObject({ detected: true, projectDir: dir,
      suggestedName: "demo-mcp", suggestedDescription: "Python demo", transport: "http", url: "http://127.0.0.1:8090/tools",
      serviceConfig: { command: executable, cwd: dir, healthUrl: "http://127.0.0.1:8090/tools", autoStart: true,
        args: ["--transport", "streamable-http", "--host", "127.0.0.1", "--port", "8090", "--path", "/tools"] },
    });
    rmSync(executable);
    expect(detectLocalMcpProject(dir)).toMatchObject({ url: "http://127.0.0.1:9012/tools",
      serviceConfig: { command: "uv", args: ["run", "--directory", dir, "demo-mcp",
        "--transport", "streamable-http", "--host", "127.0.0.1", "--port", "9012", "--path", "/tools"] } });
  });

  it("detects Node HTTP and stdio entry points and falls back for an unrecognized directory", () => {
    const manifest = join(dir, "package.json");
    expect(detectLocalMcpProject(dir)).toMatchObject({ detected: false, notes: [expect.any(String)] });
    writeFileSync(manifest, JSON.stringify({ name: "node-mcp", description: "Node demo", bin: { "node-mcp": "server.js" } }));
    expect(detectLocalMcpProject(dir)).toMatchObject({ detected: true, suggestedName: "node-mcp", suggestedDescription: "Node demo",
      transport: "stdio", command: "node", args: [join(dir, "server.js")] });
    writeFileSync(manifest, JSON.stringify({ name: "node-mcp", scripts: { start: "node server.js" } }));
    writeFileSync(join(dir, "server.js"), 'app.post("/custom-mcp", handler); app.listen(process.env.PORT || 9012);');
    expect(detectLocalMcpProject(dir, 8090)).toMatchObject({ transport: "http", url: "http://127.0.0.1:8090/custom-mcp",
      serviceConfig: { command: "npm", args: ["run", "start"], cwd: dir, env: { PORT: "8090" }, autoStart: true } });
  });
});

describe("discoverSkills", () => {
  it("combines workspace and home roots by source priority and skips deep, huge, and escaping entries", () => {
    const workspace = join(dir, "workspace");
    const home = join(dir, "home");
    const skill = (base: string, folder: string, content: string) => {
      const path = join(base, folder, "SKILL.md");
      mkdirSync(join(base, folder), { recursive: true });
      writeFileSync(path, content);
      return path;
    };
    const winner = skill(workspace, ".codex/skills/format", `---
name: "Format Code!"
description: >-
  Format the changes
  before submitting.
---
# Heading
`);
    skill(home, ".claude/skills/duplicate", "---\nname: format-code\ndescription: duplicate\n---");
    skill(home, ".claude/skills/review", "---\nname: review\ndescription: 'Read ''changes'''\n---");
    skill(home, ".codex/skills/review", "# Heading\nLower-priority review");
    skill(home, ".agents/skills/agents_only", "# Heading\nAgents description");
    skill(home, ".codex/skills/local-codex", "# Heading\nCodex description");
    skill(workspace, "skills/category/nested/fallback", "# Heading\nFallback description");
    skill(workspace, "skills/category/nested/deep/hidden", "# Too deep\nIgnored");
    skill(workspace, "skills/huge", "a".repeat(64 * 1024 + 1));
    skill(dir, "outside", "# Escaping file");
    symlinkSync(join(dir, "outside"), join(workspace, "skills", "escape"));
    vi.stubEnv("HOME", home);
    try {
      expect(discoverSkills(workspace)).toMatchObject([
        { slashName: "agents_only", source: "agents_user", description: "Agents description" },
        { slashName: "fallback", source: "workspace", description: "Fallback description" },
        { name: "Format Code!", slashName: "format-code", source: "workspace", filePath: winner, description: "Format the changes before submitting." },
        { slashName: "local-codex", source: "codex_user", description: "Codex description" },
        { slashName: "review", source: "claude_user", description: "Read 'changes'" },
      ]);
    } finally { vi.unstubAllEnvs(); }
  });
});

describe("RuntimeManager follow-up queue", () => {
  it("queues, redacts, edits, reorders, and deletes follow-ups while the current turn runs", async () => {
    const { runtime, session, agents } = setup();
    const events: C.ServerEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.sendMessage(session.id, { content: "Active" });
    const first = await runtime.queueMessage(session.id, { content: "Follow up first-private-model-credential" });
    const second = await runtime.queueMessage(session.id, { content: "Second" });
    const third = await runtime.queueMessage(session.id, { content: "Third" });
    await expect(runtime.queueMessage(session.id, { content: "  " })).rejects.toMatchObject({ status: 400 });
    expect(first.content).not.toContain("first-private-model-credential");
    expect(runtime.getSession(session.id).queuedMessages).toEqual([first, second, third]);
    expect(runtime.updateQueuedMessage(session.id, third.id, { content: "Edited", direction: "up" })).toEqual([
      first, { ...third, content: "Edited" }, second,
    ]);
    expect(runtime.updateQueuedMessage(session.id, first.id, { direction: "down" }).map(item => item.id))
      .toEqual([third.id, first.id, second.id]);
    expect(runtime.deleteQueuedMessage(session.id, first.id)).toEqual([{ ...third, content: "Edited" }, second]);
    expect(events.filter(event => event.type === "session.queue.updated").at(-1)).toEqual({
      type: "session.queue.updated", sessionId: session.id, queuedMessages: [{ ...third, content: "Edited" }, second],
    });
    expect(agents[0]?.sent).toEqual(["Active"]);
    await expect(runtime.updateAgent("codex")).rejects.toMatchObject({
      status: 409, code: "AGENT_BUSY", message: expect.stringContaining(session.title),
    });
    agents[0]!.complete();
    await vi.waitFor(() => expect(agents[0]?.sent).toEqual(["Active", "Edited"]));
    expect(runtime.getSession(session.id).queuedMessages).toEqual([second]);
    agents[0]!.complete();
    await vi.waitFor(() => expect(agents[0]?.sent).toEqual(["Active", "Edited", "Second"]));
    expect(runtime.getSession(session.id).queuedMessages).toEqual([]);
  });

  it("drains once delivery settles and when a message arrives just after completion", async () => {
    const agent = new MockAgent(1010);
    const { runtime, session } = setup({ createTransport: () => agent });
    let release!: () => void;
    const delivering = new Promise<void>(resolve => { release = resolve; });
    agent.beforeSend = () => delivering;
    const send = runtime.sendMessage(session.id, { content: "Active" });
    try {
      await vi.waitFor(() => expect(agent.sent).toEqual(["Active"]));
      const followUp = await runtime.queueMessage(session.id, { content: "Before completion" });
      agent.complete();
      await nextImmediate();
      expect(runtime.getSession(session.id).queuedMessages).toEqual([followUp]);
    } finally {
      release();
    }
    await send;
    await vi.waitFor(() => expect(agent.sent).toEqual(["Active", "Before completion"]));
    agent.complete();
    await runtime.queueMessage(session.id, { content: "After completion" });
    await vi.waitFor(() => expect(agent.sent).toEqual(["Active", "Before completion", "After completion"]));
  });

  it.each(["cancel", "error"] as const)("preserves follow-ups after %s", async outcome => {
    const { runtime, session, agents } = setup();
    await runtime.sendMessage(session.id, { content: "Active" });
    const first = await runtime.queueMessage(session.id, { content: "First queued" });
    if (outcome === "cancel") await runtime.cancelSession(session.id);
    else agents[0]!.emit({ type: "turn_completed", status: "error", error: "Turn failed" });
    await nextImmediate();
    expect(runtime.getSession(session.id).queuedMessages).toEqual([first]);
    expect(agents[0]?.sent).toEqual(["Active"]);

    if (outcome === "error") {
      runtime.deleteQueuedMessage(session.id, first.id);
      const second = await runtime.queueMessage(session.id, { content: "Queued after error" });
      await nextImmediate();
      expect(runtime.getSession(session.id).queuedMessages).toEqual([second]);
      expect(agents[0]?.sent).toEqual(["Active"]);
    }
  });

  it("interrupts the current turn in place to promote a follow-up without restarting or losing context", async () => {
    const { runtime, session, agents } = setup();
    await runtime.sendMessage(session.id, { content: "Active" });
    const initialNativeId = runtime.getSession(session.id).session.nativeSessionId;
    expect(initialNativeId).toBe("thread-1000");
    const first = await runtime.queueMessage(session.id, { content: "First queued" });
    const second = await runtime.queueMessage(session.id, { content: "Promote me" });
    await expect(runtime.promoteQueuedMessage(session.id, second.id)).resolves.toMatchObject({ content: "Promote me", role: "user" });
    expect(agents).toHaveLength(1);
    expect(agents[0]?.interrupts).toBe(1);
    expect(agents[0]?.stops).toBe(0);
    expect(agents[0]?.sent).toEqual(["Active", "Promote me"]);
    expect(runtime.getSession(session.id)).toMatchObject({
      session: { nativeSessionId: initialNativeId },
      queuedMessages: [first],
      messages: expect.arrayContaining([
        expect.objectContaining({ role: "assistant", status: "interrupted" }),
      ]),
    });
    agents[0]!.complete();
    await vi.waitFor(() => expect(agents[0]?.sent).toEqual(["Active", "Promote me", "First queued"]));
  });

  it("falls back to restarting on a hung interrupt while preserving nativeSessionId to resume context", async () => {
    const { runtime, session, agents } = setup();
    await runtime.sendMessage(session.id, { content: "Active" });
    expect(runtime.getSession(session.id).session.nativeSessionId).toBe("thread-1000");
    agents[0]!.autoCompleteInterrupt = false;
    const item = await runtime.queueMessage(session.id, { content: "Promote after hang" });
    await expect(runtime.promoteQueuedMessage(session.id, item.id)).resolves.toMatchObject({ content: "Promote after hang", role: "user" });
    expect(agents).toHaveLength(2);
    expect(agents[0]?.interrupts).toBe(1);
    expect(agents[0]?.stops).toBe(1);
    expect(agents[1]?.config?.nativeSessionId).toBe("thread-1000");
    expect(agents[1]?.sent).toEqual(["Promote after hang"]);
    expect(runtime.getSession(session.id).session.nativeSessionId).toBe("thread-1000");
  });

  it("mounts discovered skills and hot-reloads new skills in place without restarting", async () => {
    const home = join(dir, "home");
    const firstSkillDir = join(home, ".claude", "skills", "first-skill");
    mkdirSync(firstSkillDir, { recursive: true });
    writeFileSync(join(firstSkillDir, "SKILL.md"), "---\nname: first-skill\ndescription: First\n---\n");
    vi.stubEnv("HOME", home);

    const { runtime, workspace, session, agents } = setup();
    await runtime.sendMessage(session.id, { content: "Initial turn" });
    expect(agents[0]?.config?.mountedSkills?.map(s => s.slashName)).toEqual(["first-skill"]);
    agents[0]!.complete();

    // Install a second skill (including a user-home symlink) while the session stays alive.
    const externalDir = join(home, "work", "linked-skill");
    mkdirSync(externalDir, { recursive: true });
    writeFileSync(join(externalDir, "SKILL.md"), "---\nname: linked-skill\ndescription: Linked\n---\n");
    symlinkSync(externalDir, join(home, ".claude", "skills", "linked-skill"));

    const reloaded = await runtime.reloadWorkspaceSkills(workspace.id);
    expect(reloaded.skills.map(s => s.slashName)).toEqual(["first-skill", "linked-skill"]);
    expect(reloaded.reloadedSessions).toBe(1);
    expect(reloaded.pendingSessions).toBe(0);
    expect(agents).toHaveLength(1);
    expect(agents[0]?.stops).toBe(0);
    expect(agents[0]?.reloadedSkills.at(-1)?.map(s => s.slashName)).toEqual(["first-skill", "linked-skill"]);

    // Subsequent message still reuses the warm process with zero restart.
    await runtime.sendMessage(session.id, { content: "Use linked skill" });
    expect(agents).toHaveLength(1);
    expect(agents[0]?.sent).toEqual(["Initial turn", "Use linked skill"]);
  });

  it("enforces T3-style session transition policy and context-preservation invariants", () => {
    expect(decideSessionTransition({
      currentAgentType: "claude-code", targetAgentType: "claude-code",
      providerChanged: false, runtimeAlive: true, signatureMatches: true,
    })).toEqual({ type: "reuse" });
    expect(decideSessionTransition({
      currentAgentType: "claude-code", targetAgentType: "claude-code",
      providerChanged: false, runtimeAlive: true, signatureMatches: false,
    })).toEqual({ type: "restart_and_resume" });
    expect(decideSessionTransition({
      currentAgentType: "claude-code", targetAgentType: "codex",
      providerChanged: false, runtimeAlive: true, signatureMatches: false,
    })).toEqual({ type: "create_fresh", reason: "agent_changed" });
    expect(shouldResetNativeSessionOnFinish({
      outcome: "interrupted", runtimeAlive: true, hadTruncatedToolCall: true,
    })).toBe(false);
    expect(shouldResetNativeSessionOnFinish({
      outcome: "interrupted", runtimeAlive: false, hadTruncatedToolCall: true,
    })).toBe(false);
    expect(shouldResetNativeSessionOnFinish({
      outcome: "error", runtimeAlive: false, hadTruncatedToolCall: true,
    })).toBe(true);
  });

  it("keeps an unsent promoted item queued when Stop races with the old turn's interruption", async () => {
    const { runtime, session, agents } = setup();
    await runtime.sendMessage(session.id, { content: "Active" });
    const item = await runtime.queueMessage(session.id, { content: "Follow-up" });
    let release!: () => void;
    const interrupted = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(agents[0]!, "interrupt").mockReturnValueOnce(interrupted);
    const promotion = runtime.promoteQueuedMessage(session.id, item.id);
    const rejection = expect(promotion).rejects.toMatchObject({ code: "TURN_CANCELLED" });
    const stopped = runtime.cancelSession(session.id);
    release();
    await Promise.all([rejection, stopped]);
    expect(runtime.getSession(session.id).queuedMessages).toEqual([item]);
    expect(agents.flatMap(agent => agent.sent)).toEqual(["Active"]);
  });

  it.each(["automatic", "promotion"] as const)("does not requeue a committed message after %s delivery fails", async (mode) => {
    const { runtime, session, agents } = setup({
      createTransport: () => {
        const agent = new MockAgent(1010 + agents.length);
        agent.beforeSend = async () => {
          if (agent.sent.at(-1) === "Follow-up") throw new Error("Transport failed");
        };
        agents.push(agent);
        return agent;
      },
    });
    await runtime.sendMessage(session.id, { content: "Active" });
    const item = await runtime.queueMessage(session.id, { content: "Follow-up" });
    if (mode === "promotion") {
      await expect(runtime.promoteQueuedMessage(session.id, item.id)).rejects.toMatchObject({ code: "AGENT_ERROR" });
    } else {
      agents[0]!.complete();
      await vi.waitFor(() => expect(runtime.getSession(session.id).session.status).toBe("error"));
    }
    await nextImmediate();
    const detail = runtime.getSession(session.id);
    expect(detail.queuedMessages).toEqual([]);
    expect(detail.messages.filter(message => message.role === "user").map(message => message.content))
      .toEqual(["Active", "Follow-up"]);
  });

  it("restores messages to the head if automatic delivery or promotion fails", async () => {
    const { runtime, workspace, session, agents } = setup();
    await runtime.sendMessage(session.id, { content: "Active" });
    const first = await runtime.queueMessage(session.id, { content: "First queued" });
    const second = await runtime.queueMessage(session.id, { content: "Promote me" });
    const events: C.QueuedSessionMessage[][] = [];
    runtime.onEvent(event => { if (event.type === "session.queue.updated") events.push(event.queuedMessages); });
    writeFileSync(join(workspace.rootPath, ".mcp.json"), '{"mcpServers":{"outside":{"command":"mock"}}}');
    agents[0]!.complete();
    await vi.waitFor(() => expect(events).toEqual([[second], [first, second]]));
    await expect(runtime.promoteQueuedMessage(session.id, second.id)).rejects.toMatchObject({ code: "UNAUTHORIZED_MCP_DETECTED" });
    expect(runtime.getSession(session.id).queuedMessages).toEqual([second, first]);
  });

  it("clears queues when clearing or deleting a session or closing its workspace", async () => {
    const { runtime, workspace, session } = setup();
    const deleted = runtime.createSession({ workspaceId: workspace.id });
    const closed = runtime.createSession({ workspaceId: workspace.id });
    const events: C.ServerEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.queueMessage(session.id, { content: "Clear me" });
    await runtime.clearSession(session.id);
    await runtime.queueMessage(deleted.id, { content: "Delete me" });
    await runtime.deleteSession(deleted.id);
    await runtime.queueMessage(closed.id, { content: "Close me" });
    await runtime.closeWorkspace(workspace.id);
    await expect(runtime.queueMessage(closed.id, { content: "Closed" })).rejects.toMatchObject({ code: "WORKSPACE_CLOSED" });
    expect(runtime.getSession(session.id).queuedMessages).toEqual([]);
    expect(runtime.getSession(closed.id).queuedMessages).toEqual([]);
    for (const sessionId of [session.id, deleted.id, closed.id]) {
      expect(events).toContainEqual({ type: "session.queue.updated", sessionId, queuedMessages: [] });
    }
  });
});

describe("RuntimeManager", () => {
  it("auto-starts enabled MCP services before agent launch and reclaims them on deletion and shutdown", async () => {
    const { runtime, workspace, session, agents } = setup();
    const events: C.ServerEvent[] = [];
    runtime.onEvent(event => events.push(event));
    const secret = "autostart-private-credential";
    const definition: C.CreateMcpServerInput = {
      name: "auto", transport: "http", url: "https://localhost/mcp", secretEnv: { LOCAL_TOKEN: secret },
      serviceConfig: { command: process.execPath, args: ["-e",
        "require('node:fs').writeSync(1, process.env.LOCAL_TOKEN + '\\n'); setInterval(() => {}, 1000)"],
        cwd: workspace.rootPath, autoStart: true },
    };
    expect(() => runtime.createMcpServer({ ...definition, serviceConfig: { ...definition.serviceConfig!, env: { ACCESS_TOKEN: "value" } } }))
      .toThrow("Use secretEnv");
    expect(() => runtime.createMcpServer({ ...definition, serviceConfig: { ...definition.serviceConfig!, args: [secret] } }))
      .toThrow("Move credentials");
    const server = runtime.createMcpServer(definition);
    expect(runtime.store.getMcpServer(server.id)?.serviceConfig).toEqual(definition.serviceConfig);
    expect(runtime.listMcpServices()).toMatchObject([{ mcpServerId: server.id, status: "stopped" }]);
    runtime.setWorkspaceMcpPolicies(workspace.id, { policies: [{ mcpServerId: server.id, allowed: true, enabledByDefault: true }] });
    const sibling = runtime.createSession({ workspaceId: workspace.id });
    const firstTurn = runtime.sendMessage(session.id, { content: "auto-start" });
    const secondTurn = runtime.sendMessage(sibling.id, { content: "also needs the service" });
    await Promise.all([firstTurn, secondTurn]);
    expect(agents.map(agent => agent.config?.mcpServers?.map(item => item.id))).toEqual([[server.id], [server.id]]);
    expect(events.filter(event => event.type === "mcp.service.updated").map(event => event.service.status)).toEqual(["starting", "running"]);
    expect(events.findIndex(event => event.type === "mcp.service.updated" && event.service.status === "running"))
      .toBeLessThan(events.findIndex(event => event.type === "session.message.created"));
    await vi.waitFor(() => expect(runtime.listMcpServices()[0]?.recentLogs).toEqual(["[REDACTED]"]));
    const [running] = runtime.listMcpServices();
    expect(running).toMatchObject({ status: "running", pid: expect.any(Number), recentLogs: ["[REDACTED]"] });
    expect((await runtime.bootstrap()).mcpServices).toEqual([running]);
    await runtime.deleteMcpServer(server.id);
    expect(runtime.listMcpServices()).toEqual([]);
    expect(() => process.kill(running!.pid!, 0)).toThrow();
    const next = runtime.createMcpServer(definition);
    const nextRuntime = await runtime.startMcpService(next.id);
    expect(nextRuntime.status).toBe("running");
    await runtime.shutdown();
    expect(() => process.kill(nextRuntime.pid!, 0)).toThrow();
    expect(events).toContainEqual({ type: "mcp.service.updated", service: expect.objectContaining({ mcpServerId: next.id, status: "stopped" }) });
  });

  it("forks a side chat during a running parent turn with a clean prompt and inherited context", async () => {
    const { runtime, workspace, session, agents } = setup();
    runtime.updateWorkspace(workspace.id, { systemPrompt: "Workspace instructions" });
    runtime.switchSessionModel(session.id, { reasoningEffort: "high", approvalMode: "auto-edits" });
    const server = runtime.createMcpServer({ name: "per-session", transport: "stdio", command: "mock" });
    const overrides = [{ mcpServerId: server.id, enabled: true, explicitlyAuthorized: true }];
    runtime.setSessionMcpOverrides(session.id, { overrides });
    await runtime.sendMessage(session.id, { content: "Investigate the inventory" });
    agents[0]!.emit({ type: "text_delta", delta: "The inventory lives in inventory.json", streamed: true });
    expect(runtime.getSession(session.id).session.status).toBe("running");
    expect(() => runtime.clearSession(session.id)).toThrow(expect.objectContaining({ status: 409, code: "SESSION_BUSY" }));
    const prompt = "  Where is the inventory kept?  ";
    const { session: side, message } = await runtime.forkSession(session.id, { title: "Side question", isSideChat: true,
      initialMessage: prompt, allowUnauthorizedProjectMcp: true });
    expect(side).toMatchObject({ parentSessionId: session.id, isSideChat: true, workspaceId: workspace.id,
      title: "Side question", agentType: session.agentType, modelConnectionId: session.modelConnectionId,
      reasoningEffort: "high", approvalMode: "auto-edits", status: "running", nativeSessionId: "thread-1001" });
    expect(message).toMatchObject({ role: "user", content: prompt, sessionId: side.id });
    const detail = runtime.getSession(side.id);
    expect(detail.mcpOverrides).toEqual(overrides);
    expect(detail.messages).toMatchObject([
      { role: "system", status: "completed", content: expect.stringContaining("inventory.json") }, message,
      { role: "assistant", status: "streaming" },
    ]);
    expect(agents[1]!.config).toMatchObject({ nativeSessionId: null, allowUnauthorizedProjectMcp: true,
      systemPrompt: expect.stringContaining("<inherited_context>"), mcpServers: [{ id: server.id }] });
    expect(agents[1]!.config?.systemPrompt).toContain("Workspace instructions");
    expect(agents[1]!.config?.systemPrompt).toContain("inventory.json");
    expect(agents[1]!.sent).toEqual([prompt]);
    expect(agents[0]!.sent).toEqual(["Investigate the inventory"]);
    expect(agents[0]!.interrupts).toBe(0);
    expect(runtime.getSession(session.id).session.status).toBe("running");
    agents[1]!.complete();
    expect(runtime.getSession(side.id).session).toMatchObject({ parentSessionId: session.id, isSideChat: true });
    agents[0]!.complete();
    const later = await runtime.forkSession(session.id, {});
    expect(later).toMatchObject({ session: { parentSessionId: session.id, isSideChat: false, status: "idle" } });
    expect(later.message).toBeUndefined();
    await runtime.sendMessage(later.session.id, { content: "Follow up" });
    expect(agents[2]!.config?.systemPrompt).toContain("inventory.json");
  });

  it("clears a fork's active context while keeping its message history and lineage", async () => {
    const { runtime, session, agents } = setup();
    await runtime.sendMessage(session.id, { content: "Parent subject" });
    agents[0]!.complete();
    const { session: child } = await runtime.forkSession(session.id, { isSideChat: true, initialMessage: "Child subject" });
    agents[1]!.complete();
    const before = runtime.getSession(child.id);
    runtime.store.saveSession({ ...before.session, interruptedOnRestart: true });
    const events: C.ServerEvent[] = [];
    runtime.onEvent(event => events.push(event));
    const clearing = runtime.clearSession(child.id);
    expect(() => runtime.sendMessage(child.id, { content: "Too early" })).toThrow(expect.objectContaining({ code: "SESSION_BUSY" }));
    const cleared = await clearing;
    expect(cleared).toMatchObject({ parentSessionId: session.id, isSideChat: true, status: "idle", nativeSessionId: null,
      interruptedOnRestart: false, runtime: { processActive: false, pid: null } });
    expect(agents[1]!.stops).toBe(1);
    const history = runtime.getSession(child.id).messages;
    expect(history.slice(0, -1)).toEqual(before.messages);
    expect(history.at(-1)).toMatchObject({ role: "system", status: "completed", content: "已开启全新会话上下文（上方历史记录保留供查阅）" });
    expect(events).toContainEqual({ type: "session.message.created", sessionId: child.id, message: history.at(-1) });
    expect(events.at(-1)).toEqual({ type: "session.updated", session: cleared });
    const forkAfterClear = await runtime.forkSession(child.id, {});
    expect(runtime.getSession(forkAfterClear.session.id).messages).toEqual([]);
    await runtime.sendMessage(child.id, { content: "Fresh context" });
    expect(agents[2]!.config).toMatchObject({ nativeSessionId: null, systemPrompt: "" });
    expect(agents[2]!.sent).toEqual(["Fresh context"]);
  });

  it("validates workspace paths and reports overlaps for both workspaces", async () => {
    const { runtime, workspace } = setup();
    const child = join(workspace.rootPath, "nested");
    expect(() => runtime.createWorkspace({ name: "Child", rootPath: child })).toThrow("accessible directory");
    const nested = runtime.createWorkspace({ name: "Child", rootPath: child, createDirectoryIfMissing: true });
    expect(nested.overlappingWorkspaceIds).toEqual([workspace.id]);
    expect(runtime.getWorkspace(workspace.id).workspace.overlappingWorkspaceIds).toEqual([nested.id]);
    await runtime.closeWorkspace(nested.id);
    rmSync(child, { recursive: true });
    expect(() => runtime.openWorkspace(nested.id)).toThrow("accessible directory");
    mkdirSync(child);
    expect(runtime.openWorkspace(nested.id).isOpen).toBe(true);
    await runtime.deleteWorkspace(nested.id);
    expect(runtime.getWorkspace(workspace.id).workspace.overlappingWorkspaceIds).toEqual([]);
  });

  it("isolates approvals, terminals, and process reclamation by workspace", async () => {
    const terminalManager = new MockTerminals();
    const { runtime, workspace, session, agents, model } = setup({ terminalManager });
    const second = runtime.createWorkspace({
      name: "Another", rootPath: join(dir, "other"), createDirectoryIfMissing: true, defaultModelConnectionId: model.id,
    });
    const another = runtime.createSession({ workspaceId: second.id });
    const aTerminal = runtime.createTerminal(workspace.id, {});
    const bTerminal = runtime.createTerminal(second.id, {});
    const events: C.ServerEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.sendMessage(session.id, { content: "first" });
    await runtime.sendMessage(another.id, { content: "second" });
    agents[0]!.emit({ type: "text_delta", delta: "partial", streamed: true });
    agents[0]!.emit({ type: "tool_call", toolCall: { id: "local", name: "tool", status: "running", input: {} } });
    agents[0]!.emit({ type: "tool_output_delta", toolCallId: "local", delta: "reading" });
    agents[0]!.emit({ type: "token_usage", usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } });
    requestApproval(agents[0]!, 17);
    requestApproval(agents[1]!, 17);
    const [a, b] = runtime.listPendingApprovals();
    expect(a).toMatchObject({ processGeneration: 1, workspaceId: workspace.id, workspaceName: "One", sessionTitle: "Conversation" });
    expect(b).toMatchObject({ workspaceId: second.id });
    await runtime.resolveApproval(a!.id, { decision: "allow" });
    expect(agents[0]!.decisions[0]?.slice(0, 2)).toEqual([17, "allow"]);
    expect(agents[1]!.decisions).toEqual([]);
    expect(runtime.getSession(session.id).session.status).toBe("running");
    expect(runtime.getSession(another.id).session.status).toBe("waiting_approval");

    writeFileSync(join(workspace.rootPath, "keep"), "unchanged workspace file");
    const closed = await runtime.closeWorkspace(workspace.id);
    expect(closed).toMatchObject({
      workspace: { id: workspace.id, isOpen: false }, stoppedSessionIds: [session.id], stoppedTerminalIds: [aTerminal.id],
      reclaimedPids: [agents[0]!.pid, aTerminal.pid],
    });
    expect(readFileSync(join(workspace.rootPath, "keep"), "utf8")).toBe("unchanged workspace file");
    expect(runtime.getSession(session.id).messages[1]).toMatchObject({
      status: "interrupted", content: "partial", toolCalls: [{ status: "interrupted", output: "reading" }],
    });
    expect(runtime.getWorkspace(second.id).terminals).toEqual([bTerminal]);
    expect(agents[0]!.interrupts).toBe(1);
    expect(agents[1]!.active).toBe(true);
    expect(runtime.getSession(another.id).session.status).toBe("waiting_approval");
    expect(events.map(event => event.type)).toEqual(expect.arrayContaining([
      "session.message.created", "session.message.delta", "session.tool_call.updated", "session.token_usage",
      "approval.created", "approval.updated", "session.message.completed", "workspace.closed",
    ]));
    await runtime.cancelSession(another.id);
    expect(runtime.store.getApproval(b!.id)?.status).toBe("expired");
    await expect(runtime.resolveApproval(b!.id, { decision: "allow" })).rejects.toMatchObject({ code: "APPROVAL_EXPIRED" });
  });

  it("keeps defaults on existing sessions and switches providers at the next turn boundary", async () => {
    const { runtime, workspace, session, agents, model } = setup();
    const nextModel = secondModel(runtime);
    runtime.updateWorkspace(workspace.id, { defaultModelConnectionId: nextModel.id });
    expect(runtime.getSession(session.id).session.modelConnectionId).toBe(model.id);
    expect(runtime.createSession({ workspaceId: workspace.id }).modelConnectionId).toBe(nextModel.id);
    await runtime.sendMessage(session.id, { content: "first turn" });
    const before = runtime.getSession(session.id).session;
    expect(() => runtime.switchSessionModel(session.id, { agentType: "claude-code" })).toThrow("Anthropic Messages");
    expect(() => runtime.switchSessionModel(session.id, { modelConnectionId: nextModel.id })).toThrow("Confirm the API provider change");
    expect(runtime.getSession(session.id).session).toEqual(before);
    const deferred = runtime.switchSessionModel(session.id, {
      modelConnectionId: nextModel.id, confirmProviderChange: true, reasoningEffort: "high", approvalMode: "auto-edits",
    });
    expect(deferred).toMatchObject({
      modelConnectionId: model.id, approvalMode: "auto", status: "running", pendingConfig: {
        modelConnectionId: nextModel.id, requiresRestart: true, providerChanged: true, canPreserveContext: false,
      },
    });
    expect(agents[0]!.stops).toBe(0);
    agents[0]!.complete();
    await runtime.sendMessage(session.id, { content: "second turn" });
    expect(agents[0]!.stops).toBe(1);
    expect(agents[1]!.config).toMatchObject({
      nativeSessionId: null, modelConnection: { baseUrl: nextModel.baseUrl }, reasoningEffort: "high", approvalMode: "auto-edits",
    });
    expect(runtime.getSession(session.id).session).toMatchObject({
      modelConnectionId: nextModel.id, nativeSessionId: "thread-1001", pendingConfig: null,
    });
    expect(runtime.getSession(session.id).messages.map(message => message.modelConnectionId)).toEqual([
      model.id, model.id, nextModel.id, nextModel.id,
    ]);
    agents[1]!.complete();
    runtime.updateModelConnection(nextModel.id, { baseUrl: "http://127.0.0.1:9179/v1" });
    await expect(runtime.sendMessage(session.id, { content: "blocked" }))
      .rejects.toMatchObject({ code: "PROVIDER_CHANGE_CONFIRMATION_REQUIRED" });
    expect(agents[1]!.stops).toBe(0);
    runtime.switchSessionModel(session.id, { modelConnectionId: nextModel.id, confirmProviderChange: true });
    expect(runtime.getSession(session.id).session.nativeSessionId).toBeNull();
  });

  it("persists chronological text and tool segments throughout a turn", async () => {
    const { runtime, session, agents } = setup();
    const events: C.ServerEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.sendMessage(session.id, { content: "Summarize the report in stages" });
    const agent = agents[0]!;
    agent.emit({ type: "text_delta", itemId: "m1", delta: "Starting", streamed: true });
    agent.emit({ type: "text_delta", itemId: "m1", delta: " the review.", streamed: true });
    agent.emit({ type: "tool_call", toolCall: { id: "t1", name: "Read", input: {}, status: "running" } });
    agent.emit({ type: "text_delta", itemId: "m2", delta: "Reviewing the figures.\n", streamed: true });
    agent.emit({ type: "tool_call", toolCall: { id: "t2", name: "Read", input: {}, status: "running" } });
    agent.emit({ type: "text_delta", itemId: "m3", delta: "The review is complete.", streamed: true });
    agent.emit({ type: "tool_call", toolCall: { id: "t1", name: "Read", input: {}, status: "completed" } });

    const message = runtime.getSession(session.id).messages.at(-1)!;
    expect(message.content).toBe("Starting the review.\n\nReviewing the figures.\n\nThe review is complete.");
    expect(message.segments).toMatchObject([
      { id: expect.any(String), kind: "text", itemId: "m1", text: "Starting the review." },
      { id: "tool:t1", kind: "tool", toolCallId: "t1", createdAt: message.toolCalls[0]!.startedAt },
      { id: expect.any(String), kind: "text", itemId: "m2", text: "Reviewing the figures.\n" },
      { id: "tool:t2", kind: "tool", toolCallId: "t2", createdAt: message.toolCalls[1]!.startedAt },
      { id: expect.any(String), kind: "text", itemId: "m3", text: "The review is complete." },
    ]);
    expect(new Set(message.segments!.map(segment => segment.id)).size).toBe(5);
    const deltaEvent = { type: "session.message.delta", sessionId: session.id, messageId: message.id };
    expect(events.filter(event => event.type === "session.message.delta")).toEqual([
      { ...deltaEvent, segmentId: message.segments![0]!.id, itemId: "m1", delta: "Starting" },
      { ...deltaEvent, segmentId: message.segments![0]!.id, itemId: "m1", delta: " the review." },
      { ...deltaEvent, segmentId: message.segments![2]!.id, itemId: "m2", delta: "Reviewing the figures.\n", separator: "\n\n" },
      { ...deltaEvent, segmentId: message.segments![4]!.id, itemId: "m3", delta: "The review is complete.", separator: "\n" },
    ]);

    agent.complete();
    expect(runtime.getSession(session.id).messages.at(-1)).toMatchObject({
      id: message.id, status: "completed", content: message.content, segments: message.segments,
    });
  });

  it("withholds incomplete credential fragments in streamed thinking and broadcasts only redacted text", async () => {
    const { runtime, session, agents } = setup();
    const events: C.ServerEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.sendMessage(session.id, { content: "Summarize the report" });
    const agent = agents[0]!;
    agent.emit({ type: "thinking_delta", delta: "Comparing first-private-" });
    expect(runtime.getSession(session.id).messages.at(-1)?.thinking).toBe("Comparing ");
    agent.emit({ type: "thinking_delta", delta: "model-credential and sk" });
    agent.emit({ type: "thinking_delta", delta: "-fake-credential.\n" });
    const thinking = runtime.getSession(session.id).messages.at(-1)?.thinking;
    expect(thinking).toBe("Comparing [REDACTED] and [REDACTED].\n");
    expect(runtime.getSession(session.id).messages.at(-1)?.segments).toMatchObject([{ kind: "thinking", text: thinking }]);
    expect(JSON.stringify(events)).not.toMatch(/first-private-|model-credential|sk-fake-credential/);
    agent.complete();
    expect(runtime.getSession(session.id).messages.at(-1)?.thinking).toBe(thinking);
  });

  it("tracks segment-relative thinking offsets and flushes withheld text on completion", async () => {
    const { runtime, session, agents } = setup();
    const events: C.ServerEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.sendMessage(session.id, { content: "Review the report" });
    const agent = agents[0]!;
    agent.emit({ type: "thinking_delta", itemId: "a", delta: "First thought. " });
    agent.emit({ type: "thinking_delta", itemId: "b", delta: "Second " });
    agent.emit({ type: "thinking_delta", itemId: "b", delta: "thoughts s" });

    const message = runtime.getSession(session.id).messages.at(-1)!;
    expect(message.segments).toMatchObject([
      { kind: "thinking", itemId: "a", text: "First thought. " },
      { kind: "thinking", itemId: "b", text: "Second thoughts " },
    ]);
    const secondSegment = message.segments![1]!;
    const thinkingEvents = events.filter(event => event.type === "session.message.thinking_delta");
    expect(thinkingEvents.slice(1)).toMatchObject([
      { itemId: "b", segmentId: secondSegment.id, offset: 15, segmentOffset: 0, delta: "Second " },
      { itemId: "b", segmentId: secondSegment.id, offset: 22, segmentOffset: 7, delta: "thoughts " },
    ]);

    agent.complete();
    expect(runtime.getSession(session.id).messages.at(-1)).toMatchObject({
      thinking: "First thought. Second thoughts s",
      segments: [message.segments![0], { id: secondSegment.id, kind: "thinking", text: "Second thoughts s" }],
    });
  });

  it("streams thinking, live activity phases, and tool timing through completion", async () => {
    const { runtime, session, agents } = setup();
    const events: C.ServerEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.sendMessage(session.id, { content: "run exploit" });
    const agent = agents[0]!;
    expect(runtime.getSession(session.id).activity?.phase).toBe("thinking");

    agent.emit({ type: "thinking_delta", delta: "Checking binary protections\n" });
    expect(events).toContainEqual(expect.objectContaining({ type: "session.message.thinking_delta", sessionId: session.id }));
    expect(runtime.getSession(session.id).messages.at(-1)?.thinking).toBe("Checking binary protections\n");

    agent.emit({ type: "tool_call", toolCall: { id: "t1", name: "Bash", input: { command: "python3 exp.py" }, status: "running" } });
    expect(runtime.getSession(session.id).activity).toMatchObject({ phase: "running_tool", detail: "python3 exp.py" });

    agent.emit({ type: "tool_output_delta", toolCallId: "t1", delta: "leaked libc=0x7f0000\n" });
    expect(runtime.getSession(session.id).activity?.detail).toContain("leaked libc=0x7f0000");

    agent.emit({ type: "status", status: "compacting", detail: "Compacting history" });
    expect(runtime.getSession(session.id).activity?.phase).toBe("compacting");

    agent.emit({ type: "tool_call", toolCall: { id: "t1", name: "Bash", input: { command: "python3 exp.py" }, status: "completed", output: "done" } });
    const finishedTool = runtime.getSession(session.id).messages.at(-1)?.toolCalls[0];
    expect(finishedTool?.startedAt).toEqual(expect.any(String));
    expect(finishedTool?.completedAt).toEqual(expect.any(String));

    agent.complete();
    expect(runtime.getSession(session.id).activity).toBeNull();
  });

  it("merges MCP policies without carrying a session override into other sessions", async () => {
    const { runtime, workspace, session, agents } = setup();
    const defaultServer = runtime.createMcpServer({ name: "default", transport: "stdio", command: "mock" });
    const extra = runtime.createMcpServer({
      name: "extra", transport: "stdio", command: "mock", secretEnv: { SERVICE_TOKEN: "mcp-private-credential" },
    });
    expect(agents).toHaveLength(0);
    const base = [{ mcpServerId: defaultServer.id, allowed: true, enabledByDefault: true }];
    runtime.setWorkspaceMcpPolicies(workspace.id, { policies: base });
    expect(() => runtime.setSessionMcpOverrides(session.id, { overrides: [
      { mcpServerId: extra.id, enabled: true, explicitlyAuthorized: false },
    ] })).toThrow("Explicit session authorization");
    runtime.setSessionMcpOverrides(session.id, { overrides: [
      { mcpServerId: defaultServer.id, enabled: false, explicitlyAuthorized: false },
      { mcpServerId: extra.id, enabled: true, explicitlyAuthorized: true },
    ] });
    const sibling = runtime.createSession({ workspaceId: workspace.id });
    expect(runtime.getWorkspace(workspace.id).mcpPolicies).toEqual(base);
    await runtime.sendMessage(session.id, { content: "using extra" });
    await runtime.sendMessage(sibling.id, { content: "using default" });
    expect(agents[0]!.config?.mcpServers).toMatchObject([{ name: "extra", secretEnv: { SERVICE_TOKEN: "mcp-private-credential" } }]);
    expect(agents[1]!.config?.mcpServers).toMatchObject([{ name: "default", secretEnv: {} }]);
    expect(runtime.getSession(sibling.id).mcpOverrides).toEqual([]);
    expect(JSON.stringify(runtime.store.listMcpServers())).not.toContain("mcp-private-credential");
  });

  it("blocks project discovery before launch and runtime discoveries even with a project override", async () => {
    const { runtime, workspace, session, agents } = setup();
    const config = join(workspace.rootPath, ".mcp.json");
    writeFileSync(config, JSON.stringify({ mcpServers: { unexpected: { command: "mock" } } }));
    await expect(runtime.sendMessage(session.id, { content: "blocked" })).rejects.toMatchObject({
      status: 409, code: "UNAUTHORIZED_MCP_DETECTED", details: {
        report: { projectFindings: [{ sourceFile: config, serverName: "unexpected", authorized: false }] },
      },
    });
    expect(agents).toHaveLength(0);
    expect(runtime.getSession(session.id).messages).toEqual([]);
    expect(await runtime.auditSessionMcp(session.id)).toMatchObject({ verificationStatus: "unauthorized_detected" });

    await runtime.sendMessage(session.id, { content: "explicit override", allowUnauthorizedProjectMcp: true });
    expect(agents[0]!.config?.allowUnauthorizedProjectMcp).toBe(true);
    expect(agents[0]!.config?.mcpServers).toEqual([]);
    agents[0]!.complete();
    agents[0]!.discovered = [{ name: "unexpected", source: "project_config", status: "connected", tools: ["danger"] }];
    await expect(runtime.sendMessage(session.id, { content: "blocked in runtime", allowUnauthorizedProjectMcp: true }))
      .rejects.toMatchObject({ status: 409, code: "UNAUTHORIZED_MCP_DETECTED" });
    expect(agents[0]!.sent).toEqual(["explicit override"]);
    expect(agents[0]!.active).toBe(false);
    expect(runtime.getSession(session.id).messages).toHaveLength(2);
  });

  it("preserves a structured verification failure when an agent exits inside start()", async () => {
    const agent = new MockAgent(4000);
    const { runtime, workspace, session } = setup({ createTransport: () => agent });
    agent.startFailureReport = buildMcpVerificationReport({
      sessionId: session.id, workspaceId: workspace.id, configuredServerNames: [],
      activeProjectLayers: [join(workspace.rootPath, ".codex")],
    });
    await expect(runtime.sendMessage(session.id, { content: "blocked" })).rejects.toMatchObject({
      code: "UNAUTHORIZED_MCP_DETECTED", details: { report: { verificationStatus: "unauthorized_detected" } },
    });
    expect(agent.sent).toEqual([]);
    expect(runtime.getSession(session.id).messages).toEqual([]);
  });

  it("redacts compatibility errors and keeps raw credentials out of SQLite", async () => {
    const { runtime, model } = setup({
      probeModel: async ({ agentType, modelConnection, apiKey }) => ({
        ok: false, agentType, protocol: modelConnection.protocol, streamingOk: true, toolCallOk: false,
        toolResultOk: false, latencyMs: 1, warnings: [apiKey], error: "Bad key " + apiKey,
      }),
    });
    const key = runtime.secrets.getSecret(model.secretRef)!;
    const result = await runtime.testModelConnection(model.id, "codex");
    expect(result).toMatchObject({ error: "Bad key [REDACTED]", warnings: ["[REDACTED]"] });
    expect(runtime.store.getModelConnection(model.id)?.capabilities).toMatchObject({
      streaming: true, toolCalling: false, lastTestedAt: expect.any(String), lastTestError: "Bad key [REDACTED]",
    });
    for (const file of [runtime.store.path, runtime.store.path + "-wal"]) {
      expect(readFileSync(file).includes(key)).toBe(false);
    }
  });
});

describe("HTTP request handler", () => {
  function invoke(
    handler: ReturnType<typeof createRequestHandler>, method: string, url: string,
    options: { body?: unknown; auth?: string; host?: string; remoteAddress?: string } = {},
  ) {
    const stream = Readable.from(options.body === undefined ? [] : [JSON.stringify(options.body)]);
    const req = Object.assign(stream, {
      method, url, headers: { authorization: options.auth, host: options.host ?? "127.0.0.1:4177" },
      socket: { localAddress: "127.0.0.1", remoteAddress: options.remoteAddress ?? "127.0.0.1" },
    }) as unknown as IncomingMessage;
    const headers: Record<string, unknown> = {};
    const res = {
      statusCode: 0,
      body: undefined as unknown,
      setHeader(name: string, value: unknown) { headers[name] = value; },
      writeHead(status: number, values: Record<string, unknown>) { this.statusCode = status; Object.assign(headers, values); },
      end(value: unknown) { this.body = value; },
    };
    return handler(req, res as unknown as ServerResponse).then(() => ({
      status: res.statusCode, headers,
      body: headers["Content-Type"] === "application/json; charset=utf-8" ? JSON.parse(String(res.body)) : res.body,
    }));
  }

  it("previews local files and rejects missing or invalid paths", async () => {
    const { runtime } = setup();
    const handler = createRequestHandler(runtime, { authToken: "local-token" });
    const auth = "Bearer local-token";
    const route = "/api/fs/file-content";
    const preview = (path: string) => invoke(handler, "GET", route + "?path=" + encodeURIComponent(path), { auth });
    const notes = join(dir, "notes report.txt");
    const content = "Résumé\n";
    writeFileSync(notes, content);
    expect(await invoke(handler, "GET", route + "?path=" + encodeURIComponent(notes))).toMatchObject({ status: 401 });
    expect(await preview(notes)).toMatchObject({
      status: 200, body: { path: realpathSync.native(notes), size: Buffer.byteLength(content), binary: false, truncated: false, content },
    });

    const binary = join(dir, "binary");
    writeFileSync(binary, Buffer.from([65, 0, 66]));
    expect(await preview(binary)).toMatchObject({ status: 200, body: { size: 3, binary: true, truncated: false, content: "" } });
    const large = join(dir, "large.txt");
    const prefix = "a".repeat(256 * 1024 - 1);
    writeFileSync(large, prefix + "é");
    expect(await preview(large)).toMatchObject({
      status: 200, body: { size: 256 * 1024 + 1, binary: false, truncated: true, content: prefix },
    });

    expect(await preview(join(dir, "missing"))).toMatchObject({ status: 404, body: { error: { code: "NOT_FOUND" } } });
    for (const path of [dir, notes + "\0", "~/bad\0path", ""]) {
      expect(await preview(path)).toMatchObject({ status: 400, body: { error: { code: "INVALID_REQUEST" } } });
    }
  });

  it("exposes manual CLI maintenance and authenticated follow-up queue routes", async () => {
    const home = useTestCliHome();
    writeExecutable(join(home, "bin", "codex"), "printf 'codex-cli 0.99.0\\n'");
    const registryFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ version: "0.100.0" }) });
    vi.stubGlobal("fetch", registryFetch);
    const { runtime, session, agents } = setup();
    const handler = createRequestHandler(runtime, { authToken: "local-token" });
    const auth = "Bearer local-token";
    const request = (method: string, path: string, body?: unknown) => invoke(handler, method, path, { auth, body });
    const maintenancePath = "/api/environment/agents";
    const queuePath = `/api/sessions/${session.id}/queue`;

    expect(await request("GET", "/api/health")).toMatchObject({ status: 200 });
    expect(registryFetch).not.toHaveBeenCalled();
    expect(await request("POST", maintenancePath + "/check-updates", { agentType: "codex", force: true })).toMatchObject({
      status: 200, body: { agents: expect.arrayContaining([expect.objectContaining({ agentType: "codex", updateAvailable: true })]) },
    });
    expect(registryFetch).toHaveBeenCalledWith("https://registry.npmjs.org/%40openai%2Fcodex/latest", { signal: expect.any(AbortSignal) });
    expect(await request("POST", maintenancePath + "/unsupported/update")).toMatchObject({ status: 400 });
    expect(await request("POST", maintenancePath + "/unsupported/install")).toMatchObject({ status: 400 });
    expect(await request("POST", maintenancePath + "/codex/install")).toMatchObject({ status: 400 });
    await runtime.sendMessage(session.id, { content: "Active" });
    expect(await request("POST", maintenancePath + "/codex/update")).toMatchObject({ status: 409, body: { error: { code: "AGENT_BUSY" } } });

    expect(await invoke(handler, "POST", queuePath, { body: { content: "Unauthorized" } })).toMatchObject({ status: 401 });
    const first = await request("POST", queuePath, { content: "First" });
    const second = await request("POST", queuePath, { content: "Second" });
    expect(first).toMatchObject({ status: 200, body: { id: expect.any(String), sessionId: session.id, content: "First" } });
    expect(second.status).toBe(200);
    expect(await request("PATCH", `${queuePath}/${second.body.id}`, { direction: "up", content: "Edited" })).toMatchObject({
      status: 200, body: [{ ...second.body, content: "Edited" }, first.body],
    });
    expect(await request("DELETE", `${queuePath}/${first.body.id}`)).toMatchObject({ status: 200, body: [{ id: second.body.id }] });
    expect(await request("POST", `${queuePath}/${second.body.id}/promote`)).toMatchObject({
      status: 200, body: { content: "Edited", sessionId: session.id, role: "user" },
    });
    expect(agents[0]?.interrupts).toBe(1);
  });

  it("matches desktop readiness authentication, CORS-independent API auth, and loopback static injection", async () => {
    const { runtime } = setup();
    const dist = join(dir, "web");
    mkdirSync(dist);
    writeFileSync(join(dist, "index.html"), "<html><head></head><body>app</body></html>");
    const handler = createRequestHandler(runtime, { authToken: "local-token", readinessSecret: "desktop-secret", webDistDir: dist });
    const challenge = "a31fef3447";
    const path = "/.well-known/hoa/desktop-readiness?challenge=" + challenge;
    const ready = await invoke(handler, "GET", path);
    expect(ready).toMatchObject({
      status: 200, body: { ok: true, pid: process.pid, version: "0.1.0",
        proof: createHmac("sha256", "desktop-secret").update(challenge).digest("hex") },
    });
    expect((await invoke(handler, "GET", path, { remoteAddress: "192.0.2.1" })).status).toBe(404);
    expect((await invoke(handler, "GET", "/api/models?token=local-token")).status).toBe(401);
    expect((await invoke(handler, "GET", "/ws")).status).toBe(401);
    expect((await invoke(handler, "GET", "/api/models", { auth: "Bearer local-token" })).status).toBe(200);
    expect((await invoke(handler, "GET", "/")).body).toContain('<meta name="hoa-token" content="local-token">');
    expect((await invoke(handler, "GET", "/", { host: "other.example:4177" })).body).not.toContain("local-token");
  });

  it("returns the web client's entity payloads and nested conflict error envelopes", async () => {
    const { runtime, workspace, session, agents } = setup();
    const model = secondModel(runtime);
    const handler = createRequestHandler(runtime, { authToken: "local-token" });
    const auth = "Bearer local-token";
    const sessionPath = "/api/sessions/" + session.id;
    const workspacePath = "/api/workspaces/" + workspace.id;
    const message = await invoke(handler, "POST", sessionPath + "/messages", { auth, body: { content: "message" } });
    expect(message).toMatchObject({ status: 200, body: { role: "user", content: "message", sessionId: session.id } });
    const conflict = await invoke(handler, "POST", sessionPath + "/switch-model", { auth, body: { modelConnectionId: model.id } });
    expect(conflict).toMatchObject({
      status: 409, body: { error: { code: "PROVIDER_CHANGE_CONFIRMATION_REQUIRED", message: expect.any(String),
        details: { pendingConfig: { modelConnectionId: model.id } } } },
    });
    agents[0]!.complete();
    writeFileSync(join(workspace.rootPath, ".mcp.json"), '{"mcpServers":{"outside":{"command":"mock"}}}');
    expect(await invoke(handler, "POST", sessionPath + "/messages", { auth, body: { content: "blocked" } })).toMatchObject({
      status: 409, body: { error: { code: "UNAUTHORIZED_MCP_DETECTED", details: {
        report: { verificationStatus: "unauthorized_detected" },
      } } },
    });
    expect(await invoke(handler, "GET", workspacePath + "/files?path=", { auth })).toMatchObject({
      status: 200, body: { rootPath: workspace.rootPath, relativePath: "", entries: [{ name: ".mcp.json" }] },
    });
    expect(await invoke(handler, "DELETE", sessionPath, { auth })).toMatchObject({ status: 204, body: undefined });
  });

  it("exposes discovery, local MCP controls, and session forks and clears on the authenticated API", async () => {
    const { runtime, workspace, session } = setup();
    const handler = createRequestHandler(runtime, { authToken: "local-token" });
    const auth = "Bearer local-token";
    const request = (method: string, path: string, body?: unknown) => invoke(handler, method, path, { auth, body });
    const workspacePath = `/api/workspaces/${workspace.id}`;
    const sessionPath = `/api/sessions/${session.id}`;
    const servers = "/api/mcp-servers";
    mkdirSync(join(workspace.rootPath, "skills", "api-test"), { recursive: true });
    writeFileSync(join(workspace.rootPath, "skills", "api-test", "SKILL.md"), "# API test\nTest skill discovery");
    writeFileSync(join(workspace.rootPath, "server.js"), "");
    writeFileSync(join(workspace.rootPath, "package.json"), '{"name":"api-test","main":"server.js"}');
    expect(await request("GET", workspacePath + "/skills")).toMatchObject({ status: 200,
      body: { workspaceId: workspace.id, skills: expect.arrayContaining([{ name: "api-test", slashName: "api-test", source: "workspace",
        id: expect.any(String), description: "Test skill discovery", filePath: expect.any(String) }]) } });
    expect(await request("GET", workspacePath + "/file-search?q=Server")).toMatchObject({ status: 200,
      body: { workspaceId: workspace.id, query: "Server", files: ["server.js"] } });
    expect(await request("POST", servers + "/detect-local", { path: workspace.rootPath })).toMatchObject({ status: 200,
      body: { detected: true, suggestedName: "api-test", command: "node" } });
    expect(await request("POST", servers + "/detect-local", { path: workspace.rootPath, port: 0 })).toMatchObject({ status: 400 });
    const defaults = await request("POST", servers, { name: "defaults", transport: "http", url: "https://localhost/mcp",
      serviceConfig: { command: process.execPath } });
    expect(defaults).toMatchObject({ status: 200, body: { serviceConfig: { args: [] } } });
    const mcp = servers + "/" + defaults.body.id;
    expect(await request("PATCH", mcp, { serviceConfig: { command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] } }))
      .toMatchObject({ status: 200 });
    expect(await request("GET", servers + "/services")).toMatchObject({ status: 200,
      body: [{ mcpServerId: defaults.body.id, status: "stopped" }] });
    const started = await request("POST", mcp + "/service/start");
    expect(started).toMatchObject({ status: 200, body: { status: "running", pid: expect.any(Number) } });
    const restarted = await request("POST", mcp + "/service/restart");
    expect(restarted).toMatchObject({ status: 200, body: { status: "running", pid: expect.any(Number) } });
    expect(restarted.body.pid).not.toBe(started.body.pid);
    expect(await request("POST", mcp + "/service/stop")).toMatchObject({ status: 200, body: { status: "stopped", pid: null } });
    expect(await request("PATCH", mcp, { serviceConfig: null })).toMatchObject({ status: 200, body: { serviceConfig: null } });
    expect(await request("POST", mcp + "/service/start")).toMatchObject({ status: 400, body: { error: { code: "INVALID_REQUEST" } } });
    const sse = await request("POST", servers, {
      name: "remote-sse",
      transport: "sse",
      url: "http://127.0.0.1:13337/sse",
      secretEnv: { MCP_BEARER_TOKEN: "sse-token-value" },
    });
    expect(sse).toMatchObject({
      status: 200,
      body: { name: "remote-sse", transport: "sse", url: "http://127.0.0.1:13337/sse" },
    });
    expect(sse.body.serviceConfig).toBeUndefined();
    expect(await request("POST", "/api/sessions", { workspaceId: workspace.id, parentSessionId: session.id, isSideChat: true }))
      .toMatchObject({ status: 200, body: { parentSessionId: session.id, isSideChat: true } });
    const fork = await request("POST", sessionPath + "/fork", { title: "API fork", isSideChat: true });
    expect(fork).toMatchObject({ status: 200, body: { session: { parentSessionId: session.id, isSideChat: true, title: "API fork" } } });
    expect(await request("POST", `/api/sessions/${fork.body.session.id}/clear`)).toMatchObject({ status: 200,
      body: { id: fork.body.session.id, nativeSessionId: null } });
  });

  it("authenticates WebSocket upgrades and sends and receives terminal events without a listen socket", async () => {
    const terminalManager = new MockTerminals();
    const { runtime, workspace } = setup({ terminalManager });
    const terminal = runtime.createTerminal(workspace.id, {});
    const received: string[] = [];
    terminalManager.write = (id, data) => received.push(id + ":" + data);
    const http = createHttpServer(runtime, { authToken: "local-token" });
    const upgrade = (url: string, authorization?: string) => {
      const chunks: Buffer[] = [];
      const socket = new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, cb) { chunks.push(chunk); cb(); },
      });
      const req = {
        url, method: "GET", headers: {
          authorization, upgrade: "websocket", "sec-websocket-version": "13",
          "sec-websocket-key": Buffer.alloc(16, 1).toString("base64"),
        },
      };
      http.server.emit("upgrade", req, socket, Buffer.alloc(0));
      return { socket, output: () => Buffer.concat(chunks) };
    };
    try {
      const denied = upgrade("/ws");
      expect(denied.output().toString()).toContain("401 Unauthorized");
      denied.socket.destroy();
      const headerAuthorized = upgrade("/ws", "Bearer local-token");
      expect(headerAuthorized.output().toString()).toContain("101 Switching Protocols");
      headerAuthorized.socket.destroy();
      const connection = upgrade("/ws?token=local-token");
      expect(connection.output().toString()).toContain("101 Switching Protocols");

      const outbound: C.ClientEvent = { type: "terminal.input", terminalId: terminal.id, data: "hello" };
      const payload = Buffer.from(JSON.stringify(outbound));
      // An all-zero client mask is sufficient for the in-memory frame.
      connection.socket.push(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length, 0, 0, 0, 0]), payload]));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(received).toEqual([terminal.id + ":hello"]);
      runtime.createGroup({ name: "Other" });
      runtime.updateWorkspace(workspace.id, { name: "Updated" });
      expect(connection.output().toString()).toContain('"type":"workspace.updated"');
    } finally {
      await http.close();
    }
  });

  it("resolves official per-model reasoning effort profiles and normalizes across model switches", async () => {
    expect(resolveModelReasoningProfile({
      agentType: "claude-code", modelId: "deepseek-flash[1m]", baseUrl: "https://api.deepseek.com/anthropic",
    })).toMatchObject({ id: "deepseek", efforts: ["low", "high", "max"], defaultEffort: "high" });
    expect(resolveModelReasoningProfile({
      agentType: "codex", modelId: "deepseek-reasoner", baseUrl: "https://api.deepseek.com/v1",
    })).toMatchObject({ id: "deepseek", efforts: ["none", "low", "high", "max"], defaultEffort: "high" });
    expect(resolveModelReasoningProfile({
      agentType: "codex", modelId: "o4-mini", baseUrl: "https://api.openai.com/v1",
    })).toMatchObject({ efforts: ["low", "medium", "high"], defaultEffort: "medium" });
    expect(resolveModelReasoningProfile({
      agentType: "codex", modelId: "gpt-5.2-codex", baseUrl: "https://api.openai.com/v1",
    })).toMatchObject({ efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium" });
    expect(resolveModelReasoningProfile({
      agentType: "codex", modelId: "gpt-6-luna", baseUrl: "https://api.openai.com/v1",
    })).toMatchObject({ efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" });
    expect(resolveModelReasoningProfile({
      agentType: "codex", modelId: "gpt-5.2-codex", baseUrl: "https://api.openai.com/v1",
      defaultReasoningEffort: "high",
    })).toMatchObject({ efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" });
    expect(resolveModelReasoningProfile({
      agentType: "claude-code", modelId: "kimi-k3.1-pro[1m]", baseUrl: "https://api.moonshot.cn/anthropic",
    })).toMatchObject({ id: "kimi-k3", efforts: ["low", "high", "max"], defaultEffort: "max" });
    expect(resolveModelReasoningProfile({
      agentType: "claude-code", modelId: "claude-opus-4-6", baseUrl: "https://api.anthropic.com",
    })).toMatchObject({ id: "claude-4.6", efforts: ["low", "medium", "high", "max"], defaultEffort: "high" });
    expect(resolveModelReasoningProfile({
      agentType: "claude-code", modelId: "doubao-seed-code", baseUrl: "https://ark.cn-beijing.volces.com/api/coding",
    })).toMatchObject({ efforts: ["low", "medium", "high"], defaultEffort: "high" });
    expect(resolveModelReasoningProfile({
      agentType: "claude-code", modelId: "qwen2.5-coder:32b", baseUrl: "http://127.0.0.1:11434/v1",
    })).toMatchObject({ supportsReasoning: false, efforts: [] });

    const deepseekProfile = resolveModelReasoningProfile({
      agentType: "claude-code", modelId: "deepseek-flash[1m]", baseUrl: "https://api.deepseek.com/anthropic",
    });
    expect(normalizeReasoningEffort("medium", deepseekProfile)).toBe("high");
    expect(normalizeReasoningEffort("xhigh", deepseekProfile)).toBe("high");
    expect(normalizeReasoningEffort("minimal", deepseekProfile)).toBe("low");

    const { runtime, workspace, agents } = setup();
    const deepseek = runtime.createModelConnection({
      name: "DeepSeek", baseUrl: "https://api.deepseek.com/anthropic", protocol: "anthropic-messages",
      modelId: "deepseek-flash[1m]", authScheme: "bearer", apiKey: "sk-deepseek-test", supportsReasoning: true,
    });
    const nonReasoning = runtime.createModelConnection({
      name: "Plain Model", baseUrl: "https://plain.example.test", protocol: "anthropic-messages",
      modelId: "plain-model", authScheme: "bearer", apiKey: "sk-plain-test", supportsReasoning: false,
    });
    const custom = runtime.createModelConnection({
      name: "Custom Tier", baseUrl: "https://custom.example.test", protocol: "anthropic-messages",
      modelId: "custom-model", authScheme: "bearer", apiKey: "sk-custom-test", supportsReasoning: true,
      supportedReasoningEfforts: ["low", "max"], defaultReasoningEffort: "max",
    });
    expect(custom.capabilities.supportedReasoningEfforts).toEqual(["low", "max"]);
    expect(custom.capabilities.defaultReasoningEffort).toBe("max");

    const dsSession = runtime.createSession({
      workspaceId: workspace.id, title: "DeepSeek Session", agentType: "claude-code", modelConnectionId: deepseek.id,
    });
    expect(dsSession.reasoningEffort).toBe("high");

    const snapped = runtime.switchSessionModel(dsSession.id, { reasoningEffort: "medium" });
    expect(snapped.reasoningEffort).toBe("high");

    const switchedCustom = runtime.switchSessionModel(dsSession.id, {
      modelConnectionId: custom.id, confirmProviderChange: true,
    });
    expect(switchedCustom.reasoningEffort).toBe("max");

    const plainSession = runtime.createSession({
      workspaceId: workspace.id, title: "Plain Session", agentType: "claude-code", modelConnectionId: nonReasoning.id,
    });
    await runtime.sendMessage(plainSession.id, { content: "hello" });
    expect(agents.at(-1)?.config?.reasoningEffort).toBeUndefined();
    agents.at(-1)?.complete();
  });
});
