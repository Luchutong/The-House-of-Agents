import type { ChildProcess } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { get } from "node:http";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { API_ROUTES, type LocalEnvironmentBootstrap } from "@hoa/contracts";

export function createReadinessProof(secret: string | Buffer, challenge: string): string {
  return createHmac("sha256", secret).update(challenge, "utf8").digest("hex");
}

export function verifyReadinessProof(secret: string | Buffer, challenge: string, proof: string): boolean {
  if (typeof proof !== "string" || !/^[0-9a-f]{64}$/i.test(proof)) return false;
  return timingSafeEqual(Buffer.from(createReadinessProof(secret, challenge), "hex"), Buffer.from(proof, "hex"));
}

const host = "127.0.0.1";

export async function findFreeLoopbackPort(first = 4177, last = 4277): Promise<number> {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || first > last || last > 65535) {
    throw new RangeError("Invalid backend port range");
  }
  for (let port = first; port <= last; port++) {
    const available = await new Promise<boolean>((resolve, reject) => {
      const server = createServer();
      server.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(false);
        else reject(error);
      });
      server.listen({ host, port, exclusive: true }, () => server.close((error) => {
        if (error) reject(error);
        else resolve(true);
      }));
    });
    if (available) return port;
  }
  throw new Error("No free loopback backend port");
}

function requestReadinessProof(url: URL, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const request = get(url, { signal, agent: false }, (response) => {
      if (response.statusCode !== 200) {
        response.destroy();
        resolve(null);
        return;
      }
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > 1024) response.destroy(new Error("Readiness response is too large"));
      });
      response.on("error", reject);
      response.on("end", () => {
        try {
          const result = JSON.parse(body) as { proof?: unknown } | null;
          resolve(typeof result?.proof === "string" ? result.proof : null);
        } catch {
          resolve(null);
        }
      });
    });
    request.on("error", reject);
  });
}

export interface BackendLaunch {
  child: ChildProcess;
  // wsl.exe runs on Windows. Stop the identified Linux process before
  // terminating its Windows launcher if it is still around.
  stopGuest?: () => Promise<void>;
}

export interface LocalBackendProcessOptions {
  findPort?: () => Promise<number>;
  requestProof?: (url: URL, signal: AbortSignal) => Promise<string | null>;
  readinessTimeoutMs?: number;
  pollIntervalMs?: number;
}

type Identity = Pick<LocalEnvironmentBootstrap, "id" | "label" | "kind" | "runningDistro">;
type ActiveLaunch = BackendLaunch & {
  finished: Promise<Error>;
  exited: boolean;
};

function writeBootstrap(child: ChildProcess, payload: object): Promise<void> {
  const stdin = child.stdin;
  if (!stdin) return Promise.reject(new Error("Backend has no bootstrap pipe"));
  return new Promise((resolve, reject) => {
    stdin.on("error", reject);
    stdin.end(JSON.stringify(payload) + "\n", resolve);
  });
}

async function childExitedWithin(active: ActiveLaunch, timeout: number): Promise<boolean> {
  const timer = new AbortController();
  try {
    return await Promise.race([
      active.finished.then(() => true),
      delay(timeout, false, { signal: timer.signal }),
    ]);
  } finally {
    timer.abort();
  }
}

export class LocalBackendProcess {
  private active?: ActiveLaunch;
  private bootstrap?: LocalEnvironmentBootstrap;

  constructor(private readonly options: LocalBackendProcessOptions = {}) {}

  getBootstrap(): LocalEnvironmentBootstrap | null {
    return this.bootstrap ? { ...this.bootstrap } : null;
  }

  async start(identity: Identity, launch: (launchId: string) => BackendLaunch,
    signal: AbortSignal, onExit: (error: Error) => void): Promise<void> {
    const port = await (this.options.findPort ?? findFreeLoopbackPort)();
    signal.throwIfAborted();
    const loopback = `${host}:${port}`;
    const bootstrapToken = randomBytes(32).toString("hex");
    const readinessSecret = randomBytes(32).toString("hex");
    const launchId = randomBytes(24).toString("hex");
    const process = launch(launchId);
    const { child } = process;
    let finish!: (error: Error) => void;
    const finished = new Promise<Error>((resolve) => { finish = resolve; });
    const active: ActiveLaunch = { ...process, finished, exited: false };
    this.active = active;
    child.stdout?.resume();
    child.stderr?.resume();
    const exited = (error: Error) => {
      if (active.exited) return;
      active.exited = true;
      finish(error);
      if (this.active === active && this.bootstrap) {
        this.bootstrap = undefined;
        onExit(error);
      }
    };
    child.on("error", (error) => {
      // Spawn failures have no pid. A signal failure on a running process
      // must not be mistaken for its exit.
      if (!child.pid) exited(error);
    });
    child.once("exit", (code, exitSignal) => {
      exited(new Error(`Local backend exited (${exitSignal ?? code ?? "unknown"})`));
    });

    const deadline = AbortSignal.timeout(this.options.readinessTimeoutMs ?? 30_000);
    const startup = AbortSignal.any([signal, deadline]);
    try {
      await Promise.race([
        (async () => {
          await writeBootstrap(child, { host, port, bootstrapToken, readinessSecret });
          const base = `http://${loopback}`;
          while (!startup.aborted) {
            const challenge = randomBytes(32).toString("hex");
            const url = new URL(API_ROUTES.readiness, base);
            url.searchParams.set("challenge", challenge);
            const requestSignal = AbortSignal.any([startup, AbortSignal.timeout(1_000)]);
            const proof = await (this.options.requestProof ?? requestReadinessProof)(url, requestSignal).catch(() => null);
            startup.throwIfAborted();
            if (active.exited) throw await finished;
            if (proof !== null && verifyReadinessProof(readinessSecret, challenge, proof)) {
              this.bootstrap = {
                ...identity, httpBaseUrl: base, wsBaseUrl: `ws://${loopback}`, bootstrapToken, ready: true,
              };
              return;
            }
            await delay(this.options.pollIntervalMs ?? 200, undefined, { signal: startup });
          }
          startup.throwIfAborted();
        })(),
        finished.then((error) => { throw error; }),
      ]);
    } catch (error) {
      await this.stop();
      if (deadline.aborted && !signal.aborted) throw new Error("Local backend did not prove readiness before the timeout");
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.bootstrap = undefined;
    const active = this.active;
    if (!active) return;
    this.active = undefined;
    try {
      await active.stopGuest?.();
    } finally {
      if (!active.exited) {
        active.child.kill("SIGTERM");
        if (!await childExitedWithin(active, 1_000)) {
          active.child.kill("SIGKILL");
          if (!await childExitedWithin(active, 1_000)) throw new Error("Local backend did not exit after termination");
        }
      }
    }
  }
}
