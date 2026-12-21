#!/usr/bin/env node
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    marker: { type: "string" },
    "tool-name": { type: "string" },
    "server-name": { type: "string" },
  },
});

const marker = values.marker ?? process.env.HOA_MCP_MARKER ?? "default-marker";
const toolName = values["tool-name"] ?? process.env.HOA_MCP_TOOL_NAME ?? "probe";
const serverName = values["server-name"] ?? process.env.HOA_MCP_SERVER_NAME ?? "sample-mcp";
const tool = {
  name: toolName,
  description: "Returns marker for isolation test",
  inputSchema: { type: "object", properties: { echo: { type: "string" } } },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

function respond(message, framed) {
  const json = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write(framed ? `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}` : `${json}\n`);
}

function handle(payload, framed) {
  let request;
  try {
    request = JSON.parse(payload.toString("utf8"));
  } catch {
    respond({ id: null, error: { code: -32700, message: "Parse error" } }, framed);
    return;
  }
  if (request?.jsonrpc !== "2.0" || typeof request.method !== "string") {
    respond({ id: request?.id ?? null, error: { code: -32600, message: "Invalid request" } }, framed);
    return;
  }
  if (request.method === "notifications/initialized" || !Object.hasOwn(request, "id")) return;

  const { id, method, params } = request;
  let result;
  switch (method) {
    case "initialize":
      result = {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: serverName, version: "0.1.0" },
      };
      break;
    case "tools/list":
      result = { tools: [tool] };
      break;
    case "tools/call":
      if (params?.name !== toolName) {
        respond({ id, error: { code: -32602, message: "Unknown tool" } }, framed);
        return;
      }
      result = {
        content: [{
          type: "text",
          text: JSON.stringify({ marker, serverName, toolName, pid: process.pid, echo: params.arguments?.echo ?? null }),
        }],
      };
      break;
    case "ping":
      result = {};
      break;
    default:
      respond({ id, error: { code: -32601, message: "Method not found" } }, framed);
      return;
  }
  respond({ id, result }, framed);
}

let pending = Buffer.alloc(0);
let contentLength;
process.stdin.on("data", chunk => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length > 0) {
    if (contentLength !== undefined) {
      if (pending.length < contentLength) return;
      handle(pending.subarray(0, contentLength), true);
      pending = pending.subarray(contentLength);
      contentLength = undefined;
      continue;
    }

    const newline = pending.indexOf(10);
    if (newline === -1) return;
    const firstLine = pending.toString("utf8", 0, newline);
    if (/^[\w-]+:/.test(firstLine)) {
      const headerEnd = /\r?\n\r?\n/.exec(pending.toString("latin1"));
      if (!headerEnd) return;
      const headers = pending.toString("ascii", 0, headerEnd.index);
      pending = pending.subarray(headerEnd.index + headerEnd[0].length);
      const length = /^Content-Length:[ \t]*(\d+)[ \t]*\r?$/im.exec(headers);
      if (!length || !Number.isSafeInteger(Number(length[1]))) {
        respond({ id: null, error: { code: -32700, message: "Invalid Content-Length" } }, true);
        continue;
      }
      contentLength = Number(length[1]);
    } else {
      const line = pending.subarray(0, newline);
      pending = pending.subarray(newline + 1);
      if (firstLine.trim()) handle(line, false);
    }
  }
});
