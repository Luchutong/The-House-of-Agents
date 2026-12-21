import type { CreateTerminalInput, ServerEvent, TerminalSessionInfo, Workspace } from "@hoa/contracts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import type { IPty } from "node-pty";
import { signalGroup } from "./agentProcess.js";
import { buildSafeChildEnv } from "./types.js";

const require = createRequire(import.meta.url);

type TerminalEvent = Extract<ServerEvent, { type: "terminal.created" | "terminal.output" | "terminal.exited" }>;
type TerminalWorkspace = Pick<Workspace, "id" | "rootPath"> & Partial<Pick<Workspace, "envVars">>;

interface TerminalProcess {
  pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal: NodeJS.Signals): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (exitCode: number | null) => void): void;
}

interface TerminalEntry {
  info: TerminalSessionInfo;
  process: TerminalProcess;
  closed: Promise<void>;
  closing?: Promise<number | null>;
}

const pythonPty = String.raw`
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios

def tty_size(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

def close_session(session, sig):
    for entry in os.scandir("/proc"):
        if not entry.name.isdecimal():
            continue
        try:
            with open(entry.path + "/stat") as stat:
                fields = stat.read().rsplit(")", 1)[1].split()
            if int(fields[3]) == session:
                os.kill(int(entry.name), sig)
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            pass

def terminate(signum, frame):
    raise SystemExit(128 + signum)

shell = sys.argv[1]
cols, rows = int(sys.argv[2]), int(sys.argv[3])
pid, master = pty.fork()
if pid == 0:
    tty_size(0, cols, rows)
    os.execv(shell, [shell, *sys.argv[4:]])

signal.signal(signal.SIGTERM, terminate)
signal.signal(signal.SIGHUP, terminate)
os.set_blocking(master, False)
incoming, pending = bytearray(), bytearray()
try:
    while True:
        readable, writable, _ = select.select([0, master], [master] if pending else [], [])
        if 0 in readable:
            chunk = os.read(0, 65536)
            if not chunk:
                break
            incoming.extend(chunk)
            while b"\n" in incoming:
                line, _, incoming = incoming.partition(b"\n")
                frame = json.loads(line)
                if "data" in frame:
                    pending.extend(base64.b64decode(frame["data"]))
                else:
                    tty_size(master, frame["cols"], frame["rows"])
        if master in readable:
            try:
                data = os.read(master, 65536)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                break
            if not data:
                break
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
        if master in writable:
            try:
                del pending[:os.write(master, pending)]
            except BlockingIOError:
                pass
finally:
    close_session(pid, signal.SIGKILL)
    os.close(master)
    _, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

function pythonTerminal(
  shell: string, args: string[], cwd: string, env: Record<string, string>, cols: number, rows: number,
): TerminalProcess {
  const child = spawn("python3", ["-I", "-c", pythonPty, shell, String(cols), String(rows), ...args], {
    cwd, env, detached: true, stdio: "pipe",
  });
  let onData: (data: string) => void = () => {};
  child.on("error", error => onData(error.message + "\r\n"));
  child.stdin.on("error", () => {});
  if (child.pid === undefined) throw new Error("Could not start python3 for the fallback terminal");

  function send(frame: Record<string, unknown>) {
    child.stdin.write(JSON.stringify(frame) + "\n");
  }

  return {
    pid: child.pid,
    write: data => send({ data: Buffer.from(data).toString("base64") }),
    resize: (cols, rows) => send({ cols, rows }),
    kill: signal => signalGroup(child.pid!, signal),
    onData(listener) {
      onData = listener;
      child.stdout.setEncoding("utf8").on("data", listener);
      child.stderr.setEncoding("utf8").on("data", listener);
    },
    onExit(listener) { child.once("close", listener); },
  };
}

// Job-control shells can move foreground and background jobs into separate
// process groups. The terminal session ID still identifies those jobs.
function killTerminalSession(pid: number, signal: NodeJS.Signals): void {
  const members = new Set([pid]);
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(fields[3]) === pid) members.add(Number(entry));
    } catch (error) {
      if (!["ENOENT", "ESRCH", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  for (const member of members) {
    try {
      process.kill(member, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

function startTerminal(
  shell: string, args: string[], cwd: string, env: Record<string, string>, cols: number, rows: number,
): TerminalProcess {
  let terminal: IPty;
  try {
    const pty = require("node-pty") as typeof import("node-pty");
    terminal = pty.spawn(shell, args, { cwd, env, cols, rows, name: env.TERM });
  } catch {
    return pythonTerminal(shell, args, cwd, env, cols, rows);
  }
  const pid = terminal.pid;
  return {
    pid,
    write(data) { terminal.write(data); },
    resize(cols, rows) { terminal.resize(cols, rows); },
    kill(signal) { killTerminalSession(pid, signal); },
    onData(listener) { terminal.onData(listener); },
    onExit(listener) {
      terminal.onExit(({ exitCode }) => {
        try { killTerminalSession(pid, "SIGKILL"); } finally { listener(exitCode); }
      });
    },
  };
}

function validateSize(cols: number, rows: number): void {
  if (![cols, rows].every(value => Number.isInteger(value) && value >= 1 && value <= 65535)) {
    throw new RangeError("Invalid terminal dimensions");
  }
}

export interface TerminalManagerOptions {
  shell?: string;
  knownSecrets?: () => Iterable<string>;
  onEvent?: (event: TerminalEvent) => void;
}

export class TerminalManager {
  readonly #entries = new Map<string, TerminalEntry>();
  readonly #listeners = new Set<(event: TerminalEvent) => void>();
  readonly #options: TerminalManagerOptions;

  constructor(options: TerminalManagerOptions = {}) {
    this.#options = options;
    if (options.onEvent) this.#listeners.add(options.onEvent);
  }

  onEvent(listener: (event: TerminalEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #emit(event: TerminalEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  createTerminal(workspace: TerminalWorkspace, options: CreateTerminalInput = {}): TerminalSessionInfo {
    const cwd = realpathSync.native(workspace.rootPath);
    if (!statSync(cwd).isDirectory()) throw new Error("Expected a terminal working directory");
    const cols = options.cols ?? 80;
    const rows = options.rows ?? 24;
    validateSize(cols, rows);
    const shell = this.#options.shell ?? "/bin/bash";
    const args = shell.endsWith("/bash") ? ["--noprofile", "--norc", "-i"] : ["-i"];
    const env = buildSafeChildEnv(workspace.envVars, this.#options.knownSecrets?.());
    const terminal = startTerminal(shell, args, cwd, env, cols, rows);
    const id = randomUUID();
    const workspaceId = workspace.id;
    const info: TerminalSessionInfo = {
      id, workspaceId, title: options.title ?? "Terminal", cwd, shell,
      pid: terminal.pid, alive: true, createdAt: new Date().toISOString(),
    };
    let resolveClosed!: () => void;
    const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
    this.#entries.set(id, { info, process: terminal, closed });
    terminal.onData(data => this.#emit({ type: "terminal.output", terminalId: id, workspaceId, data }));
    terminal.onExit(exitCode => {
      this.#entries.delete(id);
      resolveClosed();
      this.#emit({ type: "terminal.exited", terminalId: id, workspaceId, exitCode });
    });
    this.#emit({ type: "terminal.created", terminal: { ...info } });
    return { ...info };
  }

  write(terminalId: string, data: string): void {
    const entry = this.#entries.get(terminalId);
    if (!entry || entry.closing) throw new Error("Terminal is not running");
    entry.process.write(data);
  }

  resize(terminalId: string, cols: number, rows: number): void {
    validateSize(cols, rows);
    const entry = this.#entries.get(terminalId);
    if (!entry || entry.closing) throw new Error("Terminal is not running");
    entry.process.resize(cols, rows);
  }

  async closeTerminal(terminalId: string): Promise<number | null> {
    const entry = this.#entries.get(terminalId);
    if (!entry) return null;
    entry.closing ??= (async () => {
      entry.process.kill("SIGTERM");
      const timer = setTimeout(() => entry.process.kill("SIGKILL"), 500);
      try {
        await entry.closed;
      } finally {
        clearTimeout(timer);
      }
      return entry.info.pid;
    })();
    return entry.closing;
  }

  async closeWorkspaceTerminals(workspaceId: string): Promise<number[]> {
    return this.#closeTerminals(this.listTerminals(workspaceId));
  }

  listTerminals(workspaceId?: string): TerminalSessionInfo[] {
    return [...this.#entries.values()].map(({ info }) => info)
      .filter(info => workspaceId === undefined || workspaceId === info.workspaceId)
      .map(info => ({ ...info }));
  }

  async disposeAll(): Promise<number[]> {
    return this.#closeTerminals(this.listTerminals());
  }

  async #closeTerminals(terminals: TerminalSessionInfo[]): Promise<number[]> {
    const pids = await Promise.all(terminals.map(({ id }) => this.closeTerminal(id)));
    return pids.filter(pid => pid !== null);
  }
}
