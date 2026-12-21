import { buildSafeChildEnv, redactSecrets } from "@hoa/agent-runtime";
import type { McpLocalProjectDetection, McpServerDef, McpServiceRuntime, ServerEvent } from "@hoa/contracts";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { basename, isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { invalid, ServerError } from "./errors.js";
import { readWorkspaceFileContent, resolveContainedPath, searchWorkspaceFiles } from "./fileBrowser.js";

const pollMs = 150;
const readinessMs = 8000;
const stopGraceMs = 2000;
const useProcessGroup = process.platform !== "win32";

interface ManagedService {
  runtime: McpServiceRuntime;
  child: ChildProcessByStdio<null, Readable, Readable>;
  readiness: AbortController;
  start: Promise<McpServiceRuntime>;
  exit: Promise<void>;
  exited: boolean;
  terminate?: Promise<void>;
  stop?: Promise<McpServiceRuntime>;
}

function directory(path: string, label: string): string {
  if (!path.trim() || path.includes("\0")) invalid(`${label} must be an accessible directory`);
  try {
    const resolved = realpathSync.native(resolve(path));
    if (statSync(resolved).isDirectory()) return resolved;
  } catch { /* Report invalid paths through the API. */ }
  invalid(`${label} must be an accessible directory`);
}

function loopbackEndpoint(url: string | undefined): { hosts: string[]; port: number } | undefined {
  if (!url) return undefined;
  const endpoint = URL.parse(url);
  if (endpoint?.protocol !== "http:" || endpoint.username || endpoint.password) return undefined;
  const hosts = endpoint.hostname === "localhost" ? ["127.0.0.1", "::1"] : [endpoint.hostname];
  if (hosts[0] !== "127.0.0.1") return undefined;
  return { hosts, port: Number(endpoint.port || 80) };
}

async function wait(ms: number, signal: AbortSignal): Promise<void> {
  try { await delay(ms, undefined, { signal }); }
  catch (error) { if (!signal.aborted) throw error; }
}

function canConnect(host: string, port: number, timeout: number, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(false);
    const socket = createConnection({ host, port });
    const settle = (connected: boolean) => {
      signal.removeEventListener("abort", abort);
      socket.destroy();
      resolve(connected);
    };
    const abort = () => settle(false);
    signal.addEventListener("abort", abort, { once: true });
    socket.setTimeout(timeout, abort).once("error", abort).once("connect", () => settle(true));
  });
}

async function ready(endpoint: ReturnType<typeof loopbackEndpoint>, signal: AbortSignal): Promise<boolean> {
  if (!endpoint) {
    await wait(400, signal);
    return !signal.aborted;
  }
  const deadline = performance.now() + readinessMs;
  while (!signal.aborted && performance.now() < deadline) {
    const nextPoll = Math.min(performance.now() + pollMs, deadline);
    const results = await Promise.all(endpoint.hosts.map(host => canConnect(host, endpoint.port, Math.max(1, nextPoll - performance.now()), signal)));
    if (results.some(Boolean)) return !signal.aborted;
    await wait(Math.max(0, nextPoll - performance.now()), signal);
  }
  return false;
}

export class McpServiceManager {
  private readonly runtimes = new Map<string, McpServiceRuntime>();
  private readonly processes = new Map<string, ManagedService>();
  private readonly pendingStarts = new Map<string, Promise<McpServiceRuntime>>();
  private readonly listeners = new Set<(event: ServerEvent) => void>();

  constructor(private readonly redact: (text: string) => string = text => text) {}

  onEvent(listener: (event: ServerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(event: ServerEvent): void {
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* A subscriber cannot interrupt process cleanup. */ }
    }
  }

  getRuntime(mcpServerId: string): McpServiceRuntime {
    const runtime = this.runtimes.get(mcpServerId);
    return runtime ? { ...runtime, recentLogs: [...runtime.recentLogs] } : {
      mcpServerId, status: "stopped", pid: null, startedAt: null, lastError: null, lastExitCode: null, recentLogs: [],
    };
  }

  listRuntimes(serverIds: readonly string[] = [...this.runtimes.keys()]): McpServiceRuntime[] {
    return serverIds.map(id => this.getRuntime(id));
  }

  private updated(id: string): McpServiceRuntime {
    const runtime = this.getRuntime(id);
    this.emit({ type: "mcp.service.updated", service: { ...runtime, recentLogs: [...runtime.recentLogs] } });
    return runtime;
  }

  start(server: McpServerDef, resolvedSecrets: Record<string, string> = {}): Promise<McpServiceRuntime> {
    const { id, serviceConfig: config } = server;
    if (typeof config?.command !== "string" || !config.command.trim() || config.command.includes("\0")) {
      return Promise.reject(new ServerError(400, "INVALID_REQUEST", "MCP service command is required"));
    }
    const current = this.processes.get(id);
    if (current?.stop) return current.stop;
    if (current) return Promise.resolve(current.runtime.status === "starting" ? current.start : this.getRuntime(id));
    const inflight = this.pendingStarts.get(id);
    if (inflight) return inflight;

    let cwd: string;
    try {
      cwd = config.cwd === undefined ? process.cwd() : directory(config.cwd, "MCP service working directory");
    } catch (error) {
      return Promise.reject(error);
    }
    const command = !isAbsolute(config.command) && (config.command.includes("/") || (process.platform === "win32" && config.command.includes("\\")))
      ? resolve(cwd, config.command) : config.command;
    const endpoint = loopbackEndpoint(config.healthUrl || (server.transport !== "stdio" ? server.url : undefined));
    const secrets = Object.values(resolvedSecrets);
    const secretLines = secrets.flatMap(secret => secret.split(/\r\n|\r|\n/));
    const safe = (line: string) => this.redact(redactSecrets(line, secretLines));
    const env = { ...buildSafeChildEnv({ ...server.env, ...config.env }, secrets), ...resolvedSecrets };
    const runtime = this.getRuntime(id);
    Object.assign(runtime, { status: "starting", pid: null, startedAt: new Date().toISOString(), lastError: null, lastExitCode: null });
    this.runtimes.set(id, runtime);
    this.updated(id);

    const task = (async () => {
      if (endpoint) {
        const probeAbort = new AbortController();
        const occupied = (
          await Promise.all(endpoint.hosts.map(host => canConnect(host, endpoint.port, 150, probeAbort.signal)))
        ).some(Boolean);
        if (occupied) {
          Object.assign(runtime, {
            status: "error",
            pid: null,
            lastError: `Port ${endpoint.port} is already in use by another process`,
          });
          return this.updated(id);
        }
      }

      let child: ManagedService["child"];
      try {
        child = spawn(command, config.args, { cwd, env, detached: useProcessGroup, stdio: ["ignore", "pipe", "pipe"] });
      } catch (error) {
        runtime.status = "error";
        runtime.lastError = safe(String(error));
        return this.updated(id);
      }
      runtime.pid = child.pid ?? null;
      const readiness = new AbortController();
      let resolveExit!: () => void;
      const exit = new Promise<void>(resolve => { resolveExit = resolve; });
      const service: ManagedService = {
        runtime, child, readiness, exit, exited: false,
        start: Promise.resolve().then(() => this.finishStart(id, service, endpoint)),
      };
      this.processes.set(id, service);

      const exited = (code: number | null, signal: NodeJS.Signals | null, error?: Error) => {
        if (service.exited) return;
        service.exited = true;
        runtime.lastExitCode = code;
        resolveExit();
        readiness.abort();
        if (service.stop || service.terminate) return;
        if (useProcessGroup && child.pid) this.signal(service, "SIGKILL");
        this.processes.delete(id);
        runtime.pid = null;
        const starting = runtime.status === "starting";
        runtime.status = starting || error || code !== 0 || signal ? "error" : "stopped";
        runtime.lastError = runtime.status === "error" ? safe(error?.message ??
          `MCP service ${starting ? "exited before it was ready" : "exited unexpectedly"} (${signal ?? `code ${code}`})`) : null;
        if (runtime.status === "stopped") runtime.startedAt = null;
        this.updated(id);
      };
      child.once("exit", (code, signal) => exited(code, signal));
      child.on("error", error => { if (!child.pid) exited(null, null, error); });
      for (const stream of [child.stdout, child.stderr]) {
        createInterface({ input: stream, crlfDelay: Infinity }).on("line", value => {
          if (this.runtimes.get(id) !== runtime) return;
          const line = safe(value);
          runtime.recentLogs.push(line);
          if (runtime.recentLogs.length > 200) runtime.recentLogs.shift();
          this.emit({ type: "mcp.service.log", mcpServerId: id, line });
        });
      }
      return service.start;
    })().finally(() => {
      if (this.pendingStarts.get(id) === task) this.pendingStarts.delete(id);
    });
    this.pendingStarts.set(id, task);
    return task;
  }

  private async finishStart(id: string, service: ManagedService, endpoint: ReturnType<typeof loopbackEndpoint>): Promise<McpServiceRuntime> {
    const listening = await ready(endpoint, service.readiness.signal);
    if (service.stop) return service.stop;
    if (service.exited) return { ...service.runtime, recentLogs: [...service.runtime.recentLogs] };
    if (listening) {
      service.runtime.status = "running";
    } else {
      await this.terminate(service);
      if (service.stop) return service.stop;
      this.processes.delete(id);
      Object.assign(service.runtime, { status: "error", pid: null, lastError: "MCP service did not become ready within 8000 ms" });
    }
    return this.updated(id);
  }

  private signal(service: ManagedService, signal: NodeJS.Signals | 0): boolean {
    const { child } = service;
    if (!child.pid || (!useProcessGroup && service.exited)) return false;
    try {
      return useProcessGroup ? process.kill(-child.pid, signal) : child.kill(signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw error;
    }
  }

  private terminate(service: ManagedService): Promise<void> {
    return service.terminate ??= (async () => {
      this.signal(service, "SIGTERM");
      const deadline = performance.now() + stopGraceMs;
      while ((!service.exited || this.signal(service, 0)) && performance.now() < deadline) await delay(25);
      if (!service.exited || this.signal(service, 0)) this.signal(service, "SIGKILL");
      await service.exit;
    })();
  }

  stop(id: string): Promise<McpServiceRuntime> {
    const service = this.processes.get(id);
    if (!service) {
      const runtime = this.runtimes.get(id);
      if (!runtime || runtime.status === "stopped") return Promise.resolve(this.getRuntime(id));
      Object.assign(runtime, { status: "stopped", pid: null, startedAt: null, lastError: null });
      return Promise.resolve(this.updated(id));
    }
    return service.stop ??= Promise.resolve().then(async () => {
      service.readiness.abort();
      await this.terminate(service);
      this.processes.delete(id);
      Object.assign(service.runtime, { status: "stopped", pid: null, startedAt: null, lastError: null });
      return this.updated(id);
    });
  }

  async restart(server: McpServerDef, resolvedSecrets?: Record<string, string>): Promise<McpServiceRuntime> {
    await this.stop(server.id);
    return this.start(server, resolvedSecrets);
  }

  async stopAll(): Promise<void> {
    const results = await Promise.allSettled([...this.processes.keys()].map(id => this.stop(id)));
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}

const projectReadBytes = 64 * 1024;
const defaultMcpPort = 8765;

function readProjectFile(projectDir: string, file: string, wholeFile = false): string {
  try {
    const preview = readWorkspaceFileContent(projectDir, file, projectReadBytes);
    return preview.binary || (wholeFile && preview.truncated) ? "" : preview.content;
  } catch { return ""; }
}

function tomlString(value: string): string | undefined {
  const doubleQuoted = /^"(?:[^"\\]|\\.)*"/.exec(value)?.[0];
  if (doubleQuoted) {
    try { return JSON.parse(doubleQuoted) as string; } catch { return undefined; }
  }
  return /^'([^']*)'/.exec(value)?.[1];
}

function pythonMetadata(toml: string) {
  let section = "";
  let name: string | undefined;
  let description: string | undefined;
  const scripts: { name: string; module: string }[] = [];
  for (const line of toml.split(/\r?\n/)) {
    const heading = /^\s*\[([^\]]+)\]/.exec(line);
    if (heading) section = heading[1]!.trim();
    const property = /^\s*([\w.-]+|"[\w.-]+"|'[\w.-]+')\s*=\s*(.*)$/.exec(line);
    if (!property) continue;
    const key = property[1]!.replace(/^["']|["']$/g, "");
    const value = tomlString(property[2]!);
    if (!value) continue;
    if (section === "project" && key === "name") name = value;
    if (section === "project" && key === "description") description = value;
    if (section === "project.scripts" && /^[\w-][\w.-]*$/.test(key)) scripts.push({ name: key, module: value.split(":")[0]! });
  }
  const script = scripts.find(item => item.name === name) ?? scripts.find(item => /mcp/i.test(item.name)) ?? scripts[0];
  return { name, description, script };
}

const streamableHttp = /streamable[-_ ]?http|--transport[=\s]+["']?http\b/i;

function hintedPort(hints: string): number | undefined {
  const value = /--port[=\s]+["']?(\d{1,5})\b/i.exec(hints)?.[1] ??
    /(?:PORT\s*(?:\|\||\?\?)|\.listen\s*\(|\bPORT\s*=|--port[^\n]{0,90}\bdefault\s*[:=])\s*["']?(\d{1,5})\b/i.exec(hints)?.[1] ??
    /https?:\/\/(?:localhost|127\.0\.0\.1):(\d{1,5})\b/i.exec(hints)?.[1];
  const port = Number(value);
  return port > 0 && port <= 65535 ? port : undefined;
}

function hintedPath(hints: string): string {
  const path = /--path[=\s]+["']?(\/[\w./-]*)/i.exec(hints)?.[1] ??
    /(?:\b(?:app\.(?:all|get|post|use)|--path[^\n]{0,90}\bdefault\s*[:=])\s*\(?\s*["']|https?:\/\/(?:localhost|127\.0\.0\.1):\d+)(\/[\w./-]*mcp[\w./-]*)/i.exec(hints)?.[1];
  return path?.startsWith("/") && !path.startsWith("//") ? path : "/mcp";
}

function projectHints(projectDir: string, files: readonly string[]): string {
  return [...new Set(files)].map(file => readProjectFile(projectDir, file)).join("\n");
}

function localHttpSuggestion(
  base: McpLocalProjectDetection, port: number, path: string, command: string, args: string[], env?: Record<string, string>,
): McpLocalProjectDetection {
  const url = `http://127.0.0.1:${port}${path}`;
  return { ...base, detected: true, transport: "http", url, serviceConfig: {
    command, args, cwd: base.projectDir, healthUrl: url, autoStart: true, ...(env ? { env } : {}),
  } };
}

export function detectLocalMcpProject(dirPath: string, preferredPort?: number): McpLocalProjectDetection {
  const projectDir = directory(dirPath, "MCP project path");
  if (preferredPort !== undefined && (!Number.isSafeInteger(preferredPort) || preferredPort < 1 || preferredPort > 65535)) {
    invalid("MCP project port must be between 1 and 65535");
  }
  const base: McpLocalProjectDetection = {
    detected: false, projectDir, suggestedName: basename(projectDir), suggestedDescription: "", transport: "stdio", notes: [],
  };
  const docs = ["README.md", "SETUP.md"];
  const pyproject = readProjectFile(projectDir, "pyproject.toml", true);
  if (pyproject) {
    const { name, description, script } = pythonMetadata(pyproject);
    if (name) base.suggestedName = name;
    if (description) base.suggestedDescription = description;
    if (script) {
      let command = "uv";
      let args = ["run", "--directory", projectDir, script.name];
      const executable = join(".venv", "bin", script.name);
      try {
        if (statSync(resolveContainedPath(projectDir, executable)).isFile()) {
          command = join(projectDir, executable);
          args = [];
        }
      } catch { /* Fall back to uv when the project has no local entry point. */ }
      const module = script.module.replaceAll(".", "/");
      const sources = searchWorkspaceFiles(projectDir, ".py", 25).files.filter(file => file.endsWith(".py"));
      const hints = projectHints(projectDir, [...docs, `${module}.py`, `src/${module}.py`, ...sources]);
      base.notes.push(`Found Python entry point ${script.name} in pyproject.toml.`);
      if (streamableHttp.test(hints) || (/--port\b/i.test(hints) && /--path\b/i.test(hints))) {
        const port = preferredPort ?? hintedPort(hints) ?? defaultMcpPort;
        const path = hintedPath(hints);
        args.push("--transport", "streamable-http", "--host", "127.0.0.1", "--port", String(port), "--path", path);
        return localHttpSuggestion(base, port, path, command, args);
      }
      return { ...base, detected: true, command, args };
    }
    base.notes.push("No executable entry point was found in [project.scripts].");
  }

  const packageJson = readProjectFile(projectDir, "package.json", true);
  if (packageJson) {
    try {
      const pkg = JSON.parse(packageJson) as {
        name?: unknown; description?: unknown; bin?: unknown; main?: unknown; scripts?: Record<string, unknown>;
      } | null;
      if (pkg && typeof pkg === "object" && !Array.isArray(pkg)) {
        if (typeof pkg.name === "string" && pkg.name.trim()) base.suggestedName = pkg.name;
        if (typeof pkg.description === "string") base.suggestedDescription = pkg.description;
        const script = ["mcp", "start"].find(key => typeof pkg.scripts?.[key] === "string" && (pkg.scripts[key] as string).trim());
        const scriptText = script ? String(pkg.scripts?.[script]) : "";
        const scriptFile = /^\s*node\s+(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|<>]+))/.exec(scriptText)?.slice(1).find(Boolean);
        const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin && typeof pkg.bin === "object"
          ? Object.values(pkg.bin).find((item): item is string => typeof item === "string" && !!item.trim()) : undefined;
        const rawEntry = [scriptFile, bin, pkg.main].find((item): item is string => typeof item === "string" && !!item.trim() && !item.startsWith("-"));
        let containedEntry: string | undefined;
        if (rawEntry && !isAbsolute(rawEntry)) {
          try {
            const candidate = resolve(projectDir, rawEntry);
            const prefix = projectDir.endsWith("/") ? projectDir : `${projectDir}/`;
            if (candidate.startsWith(prefix)) {
              try {
                containedEntry = resolveContainedPath(projectDir, rawEntry);
              } catch (err) {
                if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") containedEntry = candidate;
              }
            }
          } catch { /* Ignore entry paths escaping projectDir. */ }
        }
        const entry = containedEntry ? rawEntry : undefined;
        if (containedEntry || script) {
          const hints = [scriptText, projectHints(projectDir, [...docs, ...(entry ? [entry] : []), "server.js", "src/server.ts", "src/index.ts"])].join("\n");
          base.notes.push(`Found Node entry point ${entry ?? `npm run ${script}`} in package.json.`);
          if (streamableHttp.test(hints) || /--port\b|\bprocess\.env\.PORT\b|\.listen\s*\(|https?:\/\/(?:127\.0\.0\.1|localhost):\d+/i.test(hints)) {
            const configuredPort = hintedPort(hints);
            const supportsPortFlag = /--port\b/i.test(hints) && !/--port[=\s]+\d/.test(scriptText);
            const port = (supportsPortFlag || /process\.env\.PORT\b/.test(hints) || !configuredPort ? preferredPort : undefined)
              ?? configuredPort ?? defaultMcpPort;
            const args = script ? ["run", script] : [containedEntry!];
            if (supportsPortFlag && (preferredPort !== undefined || configuredPort === undefined)) {
              if (script) args.push("--");
              args.push("--port", String(port));
            }
            return localHttpSuggestion(base, port, hintedPath(hints), script ? "npm" : "node", args,
              { PORT: String(port), HOST: "127.0.0.1" });
          }
          return containedEntry ? { ...base, detected: true, command: "node", args: [containedEntry] }
            : { ...base, detected: true, command: "npm", args: ["--prefix", projectDir, "run", script!] };
        }
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      base.notes.push("package.json could not be parsed.");
    }
    base.notes.push("No MCP entry point was found in package.json.");
  }
  base.notes.push("Choose the MCP transport and configure its command or URL manually.");
  return base;
}
