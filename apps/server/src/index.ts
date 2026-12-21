import { randomBytes } from "node:crypto";
import { isIP, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createHttpServer } from "./httpServer.js";
import { RuntimeManager, type RuntimeManagerOptions } from "./runtimeManager.js";

export interface HoaServerOptions extends RuntimeManagerOptions {
  host?: string;
  port?: number;
  authToken?: string;
  token?: string;
  readinessSecret?: string;
  webDistDir?: string;
  allowNonLoopback?: boolean;
}

export async function createHoaServer(options: HoaServerOptions = {}) {
  const requestedHost = options.host ?? "127.0.0.1";
  const host = requestedHost === "localhost" ? "127.0.0.1" : requestedHost;
  const port = options.port ?? 4177;
  if (host !== "127.0.0.1" && (!options.allowNonLoopback || !isIP(host))) {
    throw new Error("The server requires host 127.0.0.1 unless a non-loopback IP address is explicitly allowed");
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Port must be an integer from 0 to 65535");
  const authToken = options.authToken ?? options.token ?? randomBytes(32).toString("hex");
  if (!authToken || /[^\x21-\x7e]/.test(authToken)) throw new Error("Authentication token must contain visible ASCII characters");
  const webDistDir = options.webDistDir ?? fileURLToPath(new URL("../../web/dist/", import.meta.url));
  const runtime = new RuntimeManager({
    ...options, knownSecrets: [...(options.knownSecrets ?? []), authToken, options.readinessSecret ?? ""],
  });
  const http = createHttpServer(runtime, { authToken, readinessSecret: options.readinessSecret, webDistDir });
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      http.server.once("error", onError);
      http.server.listen(port, host, () => {
        http.server.off("error", onError);
        resolve();
      });
    });
  } catch (error) {
    await http.close();
    throw error;
  }
  const address = http.server.address() as AddressInfo;
  const urlHost = address.family === "IPv6" ? `[${host}]` : host;
  return {
    ...http, runtime, host, port: address.port, authToken,
    url: `http://${urlHost}:${address.port}/`,
  };
}

export { SqliteStore } from "./db.js";
export { inspectEnvironmentHealth } from "./envInspector.js";
export { listWorkspaceFiles, readWorkspaceFileContent } from "./fileBrowser.js";
export { RuntimeManager } from "./runtimeManager.js";
