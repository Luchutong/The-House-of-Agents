#!/usr/bin/env node
import { parseArgs } from "node:util";
import { redactSecrets } from "@hoa/agent-runtime";
import { createHoaServer, type HoaServerOptions } from "./index.js";

interface DesktopBootstrap {
  host: "127.0.0.1";
  port: number;
  bootstrapToken: string;
  readinessSecret: string;
}

async function readBootstrap(): Promise<DesktopBootstrap> {
  process.stdin.setEncoding("utf8");
  let line = "";
  for await (const chunk of process.stdin) {
    const newline = chunk.indexOf("\n");
    line += newline < 0 ? chunk : chunk.slice(0, newline);
    if (line.length > 4096) break;
    if (newline < 0) continue;
    let data: unknown;
    try { data = JSON.parse(line); } catch { break; }
    if (!data || typeof data !== "object") break;
    const { host, port, bootstrapToken, readinessSecret } = data as Partial<DesktopBootstrap>;
    if (host !== "127.0.0.1" || !Number.isInteger(port) || port! < 0 || port! > 65535 ||
        typeof bootstrapToken !== "string" || !bootstrapToken || typeof readinessSecret !== "string" || !readinessSecret) break;
    return { host, port: port!, bootstrapToken, readinessSecret };
  }
  throw new Error("Invalid desktop bootstrap payload on stdin");
}

const secrets = new Set<string>();
async function main(): Promise<void> {
  if (process.env.HOA_AUTH_TOKEN) secrets.add(process.env.HOA_AUTH_TOKEN);
  const tokenFlag = process.argv.findIndex(argument => argument === "--token");
  if (tokenFlag !== -1 && process.argv[tokenFlag + 1]) secrets.add(process.argv[tokenFlag + 1]!);
  for (const argument of process.argv) if (argument.startsWith("--token=")) secrets.add(argument.slice("--token=".length));
  const { values } = parseArgs({
    options: {
      "bootstrap-fd": { type: "string" }, port: { type: "string" }, host: { type: "string" },
      "hoa-home": { type: "string" }, token: { type: "string" },
      "allow-non-loopback": { type: "boolean" }, force: { type: "boolean" },
    },
  });
  const options: HoaServerOptions = { hoaHome: values["hoa-home"] ?? process.env.HOA_HOME };
  if (values["bootstrap-fd"] !== undefined) {
    if (values["bootstrap-fd"] !== "0") throw new Error("Only --bootstrap-fd 0 (stdin) is supported");
    const bootstrap = await readBootstrap();
    Object.assign(options, {
      host: bootstrap.host, port: bootstrap.port, authToken: bootstrap.bootstrapToken, readinessSecret: bootstrap.readinessSecret,
    });
  } else {
    const port = values.port ?? process.env.HOA_PORT ?? "4177";
    if (!/^\d+$/.test(port)) throw new Error("Invalid port");
    Object.assign(options, {
      port: Number(port), host: values.host, authToken: values.token ?? process.env.HOA_AUTH_TOKEN,
      allowNonLoopback: values["allow-non-loopback"] || values.force,
    });
  }
  for (const secret of [options.authToken, options.readinessSecret]) if (secret) secrets.add(secret);
  const server = await createHoaServer(options);
  const stop = () => {
    void server.close().catch(error => {
      console.error(server.runtime.redact(error instanceof Error ? error.message : "Server shutdown failed"));
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (values["bootstrap-fd"] === undefined) console.log(server.url);
}

void main().catch(error => {
  console.error(redactSecrets(error instanceof Error ? error.message : "Could not start the server", secrets));
  process.exitCode = 1;
});
