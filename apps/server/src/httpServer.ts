import { ALL_REASONING_EFFORTS, API_ROUTES, type ClientEvent } from "@hoa/contracts";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { invalid, ServerError } from "./errors.js";
import { browseLinuxDirectory, createLinuxDirectory, readLocalFileContent, resolveContainedPath, revealLocalPath } from "./fileBrowser.js";
import type { RuntimeManager } from "./runtimeManager.js";

export interface HttpServerOptions {
  authToken: string;
  readinessSecret?: string;
  webDistDir?: string;
}

type Parser<T> = (value: unknown, label: string) => T;

const string: Parser<string> = (value, label) => typeof value === "string" ? value : invalid(`${label} must be a string`);
const bool: Parser<boolean> = (value, label) => typeof value === "boolean" ? value : invalid(`${label} must be a boolean`);
const integer: Parser<number> = (value, label) =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : invalid(`${label} must be an integer`);
const dimension: Parser<number> = (value, label) => {
  const n = integer(value, label);
  if (n < 1 || n > 65535) invalid(`${label} must be between 1 and 65535`);
  return n;
};
const oneOf = <T extends string>(values: readonly T[]): Parser<T> => (value, label) =>
  typeof value === "string" && values.includes(value as T) ? value as T : invalid(`Invalid ${label}`);
const optional = <T>(parse: Parser<T>): Parser<T | undefined> => (value, label) =>
  value === undefined ? undefined : parse(value, label);
const nullable = <T>(parse: Parser<T>): Parser<T | null> => (value, label) =>
  value === null ? null : parse(value, label);
const array = <T>(parse: Parser<T>): Parser<T[]> => (value, label) =>
  Array.isArray(value) ? value.map((item, i) => parse(item, `${label}[${i}]`)) : invalid(`${label} must be an array`);

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${label} must be an object`);
  return value as Record<string, unknown>;
}

const stringMap: Parser<Record<string, string>> = (value, label) =>
  Object.fromEntries(Object.entries(record(value, label)).map(([key, item]) => [key, string(item, label)]));

function object<T extends Record<string, unknown>>(fields: { [K in keyof T]: Parser<T[K]> }): Parser<T> {
  return (value, label) => {
    const input = record(value, label);
    return Object.fromEntries(Object.entries(fields).map(([key, parse]) =>
      [key, parse(Object.hasOwn(input, key) ? input[key] : undefined, key)])) as T;
  };
}

const agentType = oneOf(["codex", "claude-code"] as const);
const approvalMode = oneOf(["manual", "auto-edits", "auto"] as const);
const effort = oneOf(ALL_REASONING_EFFORTS);
const protocol = oneOf(["openai-responses", "openai-chat-completions", "anthropic-messages"] as const);
const authScheme = oneOf(["api-key", "bearer"] as const);
const transport = oneOf(["stdio", "http", "sse"] as const);
const workspaceConfig = {
  groupId: optional(nullable(string)), defaultAgentType: optional(agentType),
  defaultModelConnectionId: optional(nullable(string)), defaultReasoningEffort: optional(effort),
  defaultApprovalMode: optional(approvalMode), systemPrompt: optional(string), envVars: optional(stringMap),
};
const sessionConfig = {
  agentType: optional(agentType), modelConnectionId: optional(nullable(string)),
  reasoningEffort: optional(effort), approvalMode: optional(approvalMode),
};
const modelFields = {
  authScheme: optional(authScheme), contextWindow: optional(integer), supportsReasoning: optional(bool),
  supportedReasoningEfforts: optional(nullable(array(effort))), defaultReasoningEffort: optional(nullable(effort)),
};
const mcpServiceConfig = object({
  command: string, args: (value, label) => optional(array(string))(value, label) ?? [],
  cwd: optional(string), healthUrl: optional(string), env: optional(stringMap), autoStart: optional(bool),
});
const mcpFields = {
  description: optional(string), command: optional(string), args: optional(array(string)), url: optional(string),
  env: optional(stringMap), secretEnv: optional(stringMap), serviceConfig: optional(nullable(mcpServiceConfig)),
};

async function readInput<T>(req: IncomingMessage, parse: Parser<T>): Promise<T> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 2 * 1024 * 1024) {
      req.resume();
      throw new ServerError(413, "BODY_TOO_LARGE", "Request body exceeds 2 MiB");
    }
    chunks.push(buffer);
  }
  let data: unknown;
  try { data = length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; }
  catch { invalid("Request body must be valid JSON"); }
  return parse(data, "Request body");
}

function json(res: ServerResponse, status: number, body?: unknown): void {
  res.statusCode = status;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (body === undefined) return void res.end();
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function sameToken(expected: string, actual: string | undefined | null): boolean {
  if (!actual) return false;
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}

function bearer(req: IncomingMessage): string | undefined {
  return /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? "")?.[1];
}

function localRequest(req: IncomingMessage): boolean {
  return req.socket.remoteAddress === "127.0.0.1" && req.socket.localAddress === "127.0.0.1"
    && /^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host ?? "");
}

function safeOrigin(origin: string | undefined): origin is string {
  return origin === "hoa://workbench" || (origin !== undefined && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(origin));
}

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".map": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
};

function serveStatic(
  req: IncomingMessage, res: ServerResponse, url: URL, { webDistDir, authToken }: HttpServerOptions,
): boolean {
  if (!webDistDir || (req.method !== "GET" && req.method !== "HEAD")) return false;
  let asset: string;
  try {
    const path = decodeURIComponent(url.pathname);
    asset = resolveContainedPath(webDistDir, path === "/" ? "index.html" : path.slice(1));
    if (!statSync(asset).isFile()) return false;
  } catch { return false; }
  const suffix = extname(asset);
  let body: Buffer | string = readFileSync(asset);
  if (suffix === ".html") {
    res.setHeader("Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
      "connect-src 'self' ws://127.0.0.1:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    if (localRequest(req) && ["/", "/index.html"].includes(url.pathname)) {
      const token = authToken.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
      body = body.toString("utf8").replace(/<head(?:\s[^>]*)?>/i, head => `${head}<meta name="hoa-token" content="${token}">`);
    }
  }
  res.writeHead(200, {
    "Content-Type": contentTypes[suffix] ?? "application/octet-stream", "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
  });
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
}

type RouteHandler = (req: IncomingMessage, params: string[], url: URL) => unknown;

function apiRoutes(runtime: RuntimeManager, assertOpen: () => void) {
  const routes: Array<{ method: string; parts: string[]; handler: RouteHandler }> = [];
  const route = (method: string, path: string, handler: RouteHandler) => routes.push({ method, parts: path.split("/"), handler });
  const withInput = <T>(method: string, path: string, parse: Parser<T>, handler: (data: T, params: string[]) => unknown) => {
    route(method, path, async (req, params) => {
      const input = await readInput(req, parse);
      assertOpen();
      return handler(input, params);
    });
  };
  const {
    health, bootstrap, environment, fsBrowse, fsMkdir, fsFileContent, fsReveal, groups, workspaces, sessions, models, mcpServers, approvals,
  } = API_ROUTES;
  const group = groups + "/:id";
  const workspace = workspaces + "/:id";
  const session = sessions + "/:id";
  const model = models + "/:id";
  const mcp = mcpServers + "/:id";

  route("GET", health, () => runtime.health());
  route("GET", bootstrap, () => runtime.bootstrap());
  withInput("POST", environment + "/agents/check-updates", object({ agentType: optional(agentType), force: optional(bool) }),
    data => runtime.checkAgentUpdates(data));
  route("POST", environment + "/agents/:agentType/update", (_, [type]) => runtime.updateAgent(agentType(type, "agent type")));
  route("POST", environment + "/agents/:agentType/install", (_, [type]) => runtime.installAgent(agentType(type, "agent type")));
  route("GET", fsBrowse, (_, __, url) =>
    browseLinuxDirectory(url.searchParams.get("path") ?? undefined, url.searchParams.get("hidden") === "1"));
  withInput("POST", fsMkdir, object({ parentPath: string, name: string }), data =>
    createLinuxDirectory(data.parentPath, data.name));
  route("GET", fsFileContent, (_, __, url) => readLocalFileContent(url.searchParams.get("path") ?? ""));
  withInput("POST", fsReveal, object({ path: string, openDirectory: optional(bool) }), async data => {
    await revealLocalPath(data.path, data.openDirectory ?? false);
    return { ok: true };
  });
  withInput("POST", groups, object({ name: string }), data => runtime.createGroup(data));
  withInput("PATCH", group, object({ name: optional(string), sortOrder: optional(integer), archived: optional(bool) }),
    (data, [id]) => runtime.updateGroup(id!, data));
  route("DELETE", group, (_, [id]) => runtime.deleteGroup(id!));

  withInput("POST", workspaces, object({ ...workspaceConfig, name: string, rootPath: string, createDirectoryIfMissing: optional(bool) }),
    data => runtime.createWorkspace(data));
  route("GET", workspace, (_, [id]) => runtime.getWorkspace(id!));
  withInput("PATCH", workspace, object({ ...workspaceConfig, name: optional(string), starred: optional(bool), archived: optional(bool) }),
    (data, [id]) => runtime.updateWorkspace(id!, data));
  route("POST", workspace + "/open", (_, [id]) => runtime.openWorkspace(id!));
  route("POST", workspace + "/close", (_, [id]) => runtime.closeWorkspace(id!));
  route("DELETE", workspace, (_, [id]) => runtime.deleteWorkspace(id!));
  route("GET", workspace + "/files", (_, [id], url) => runtime.files(id!, url.searchParams.get("path") ?? ""));
  route("GET", workspace + "/file-content", (_, [id], url) => runtime.fileContent(id!, url.searchParams.get("path") ?? ""));
  route("GET", workspace + "/skills", (_, [id]) => runtime.listWorkspaceSkills(id!));
  route("POST", workspace + "/skills/reload", (_, [id]) => runtime.reloadWorkspaceSkills(id!));
  route("GET", workspace + "/file-search", (_, [id], url) => runtime.searchWorkspaceFiles(id!, url.searchParams.get("q") ?? ""));
  withInput("PUT", workspace + "/mcp-policies",
    object({ policies: array(object({ mcpServerId: string, allowed: bool, enabledByDefault: bool })) }),
    (data, [id]) => runtime.setWorkspaceMcpPolicies(id!, data));
  withInput("POST", workspace + "/terminals",
    object({ title: optional(string), cols: optional(dimension), rows: optional(dimension) }),
    (data, [id]) => runtime.createTerminal(id!, data));
  route("DELETE", workspace + "/terminals/:terminalId", (_, [id, terminalId]) => runtime.deleteTerminal(id!, terminalId!));

  withInput("POST", sessions, object({ ...sessionConfig, workspaceId: string, title: optional(string),
    parentSessionId: optional(nullable(string)), isSideChat: optional(bool) }),
    data => runtime.createSession(data));
  route("GET", session, (_, [id]) => runtime.getSession(id!));
  withInput("PATCH", session, object({ title: optional(string), hasUnread: optional(bool) }),
    (data, [id]) => runtime.updateSession(id!, data));
  route("DELETE", session, (_, [id]) => runtime.deleteSession(id!));
  withInput("POST", session + "/switch-model", object({ ...sessionConfig, confirmProviderChange: optional(bool) }),
    (data, [id]) => runtime.switchSessionModel(id!, data));
  withInput("PUT", session + "/mcp-overrides",
    object({ overrides: array(object({ mcpServerId: string, enabled: bool, explicitlyAuthorized: bool })) }),
    (data, [id]) => runtime.setSessionMcpOverrides(id!, data));
  route("POST", session + "/audit-mcp", (_, [id]) => runtime.auditSessionMcp(id!));
  withInput("POST", session + "/messages", object({ content: string, allowUnauthorizedProjectMcp: optional(bool) }),
    (data, [id]) => runtime.sendMessage(id!, data));
  withInput("POST", session + "/queue", object({ content: string }),
    (data, [id]) => runtime.queueMessage(id!, data));
  withInput("PATCH", session + "/queue/:itemId", object({ content: optional(string), direction: optional(oneOf(["up", "down"] as const)) }),
    (data, [id, itemId]) => runtime.updateQueuedMessage(id!, itemId!, data));
  route("DELETE", session + "/queue/:itemId", (_, [id, itemId]) => runtime.deleteQueuedMessage(id!, itemId!));
  route("POST", session + "/queue/:itemId/promote", (_, [id, itemId]) => runtime.promoteQueuedMessage(id!, itemId!));
  route("POST", session + "/cancel", (_, [id]) => runtime.cancelSession(id!));
  withInput("POST", session + "/fork", object({ title: optional(string), isSideChat: optional(bool),
    initialMessage: optional(string), allowUnauthorizedProjectMcp: optional(bool) }),
    (data, [id]) => runtime.forkSession(id!, data));
  route("POST", session + "/clear", (_, [id]) => runtime.clearSession(id!));

  route("GET", models, () => runtime.listModelConnections());
  withInput("POST", models, object({ ...modelFields, name: string, baseUrl: string, protocol, modelId: string, apiKey: string }),
    data => runtime.createModelConnection(data));
  withInput("PATCH", model, object({ ...modelFields, name: optional(string), baseUrl: optional(string),
    protocol: optional(protocol), modelId: optional(string), apiKey: optional(string) }),
    (data, [id]) => runtime.updateModelConnection(id!, data));
  route("DELETE", model, (_, [id]) => runtime.deleteModelConnection(id!));
  withInput("POST", model + "/test", object({ agentType }), (data, [id]) => runtime.testModelConnection(id!, data.agentType));

  route("GET", mcpServers, () => runtime.store.listMcpServers());
  withInput("POST", mcpServers, object({ ...mcpFields, name: string, transport }), data => runtime.createMcpServer(data));
  route("GET", mcpServers + "/services", () => runtime.listMcpServices());
  withInput("POST", mcpServers + "/detect-local", object({ path: string, port: optional(dimension) }),
    data => runtime.detectLocalMcpProject(data));
  route("POST", mcp + "/service/start", (_, [id]) => runtime.startMcpService(id!));
  route("POST", mcp + "/service/stop", (_, [id]) => runtime.stopMcpService(id!));
  route("POST", mcp + "/service/restart", (_, [id]) => runtime.restartMcpService(id!));
  withInput("PATCH", mcp, object({ ...mcpFields, name: optional(string), transport: optional(transport) }),
    (data, [id]) => runtime.updateMcpServer(id!, data));
  route("DELETE", mcp, (_, [id]) => runtime.deleteMcpServer(id!));
  route("GET", approvals, () => runtime.listPendingApprovals());
  withInput("POST", approvals + "/:id/resolve", object({ decision: oneOf(["allow", "deny", "cancel"] as const), reason: optional(string) }),
    (data, [id]) => runtime.resolveApproval(id!, data));
  return routes;
}

function requestUrl(req: IncomingMessage): URL {
  if (!req.url?.startsWith("/") || req.url.startsWith("//")) invalid("Invalid request URL");
  try { return new URL(req.url, "http://127.0.0.1"); } catch { invalid("Invalid request URL"); }
}

function responseError(error: unknown): ServerError {
  if (error instanceof ServerError) return error;
  if (error instanceof URIError) return new ServerError(400, "INVALID_REQUEST", "Invalid URL encoding");
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT") return new ServerError(404, "NOT_FOUND", "File or directory was not found");
  if (code === "EACCES" || code === "EPERM" || code === "ELOOP") return new ServerError(403, "FORBIDDEN", "The requested resource cannot be accessed");
  if (code === "ENOTDIR" || code === "EISDIR") return new ServerError(400, "INVALID_REQUEST", "Unexpected file or directory type");
  return new ServerError(500, "INTERNAL_ERROR", "The local server could not complete this request");
}

export function createRequestHandler(runtime: RuntimeManager, options: HttpServerOptions, closing = () => false) {
  const assertOpen = () => {
    if (closing()) throw new ServerError(503, "SHUTTING_DOWN", "The server is shutting down");
  };
  const routes = apiRoutes(runtime, assertOpen);
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = requestUrl(req);
      if (url.pathname === API_ROUTES.readiness && req.method === "GET") {
        if (!options.readinessSecret || !localRequest(req)) return json(res, 404, { error: { code: "NOT_FOUND", message: "Not found" } });
        assertOpen();
        const challenge = url.searchParams.get("challenge");
        if (!challenge || !/^[a-f0-9]{1,256}$/i.test(challenge)) invalid("A hexadecimal readiness challenge is required");
        const proof = createHmac("sha256", options.readinessSecret).update(challenge, "utf8").digest("hex");
        return json(res, 200, { ok: true, proof, pid: process.pid, version: "0.1.0" });
      }

      if (url.pathname.startsWith("/api/") || url.pathname === "/api" || url.pathname === API_ROUTES.ws) {
        const origin = req.headers.origin;
        res.setHeader("Vary", "Origin");
        if (safeOrigin(origin)) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          if (req.method === "OPTIONS" && url.pathname.startsWith("/api/") && req.headers["access-control-request-method"]) {
            assertOpen();
            res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
            res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
            if (req.headers["access-control-request-private-network"] === "true") {
              res.setHeader("Access-Control-Allow-Private-Network", "true");
            }
            return json(res, 204);
          }
        }
        const sessionToken = bearer(req) ?? (url.pathname === API_ROUTES.ws ? url.searchParams.get("token") : undefined);
        if (!sameToken(options.authToken, sessionToken)) {
          res.setHeader("WWW-Authenticate", "Bearer");
          throw new ServerError(401, "UNAUTHORIZED", "Unauthorized");
        }
        assertOpen();
        if (url.pathname === API_ROUTES.ws) throw new ServerError(426, "UPGRADE_REQUIRED", "A WebSocket upgrade is required");
        const path = url.pathname.split("/");
        for (const { method, parts, handler } of routes) {
          if (req.method !== method || path.length !== parts.length) continue;
          if (!parts.every((part, i) => part.startsWith(":") ? path[i] : part === path[i])) continue;
          const params = path.filter((_, i) => parts[i]?.startsWith(":")).map(decodeURIComponent);
          const result = await handler(req, params, url);
          return json(res, result === undefined ? 204 : 200, result);
        }
      } else if (!closing() && serveStatic(req, res, url, options)) return;
      throw new ServerError(404, "NOT_FOUND", "Not found");
    } catch (cause) {
      if (res.destroyed) return;
      const { status, code, message, details } = responseError(cause);
      json(res, status, { error: { code, message: runtime.redact(message), details } });
    }
  };
}

const terminalInput = object({ type: oneOf(["terminal.input"] as const), terminalId: string, data: string });
const terminalResize = object({ type: oneOf(["terminal.resize"] as const), terminalId: string, cols: dimension, rows: dimension });

export function createHttpServer(runtime: RuntimeManager, options: HttpServerOptions) {
  let closing = false;
  const handler = createRequestHandler(runtime, options, () => closing);
  const server = createServer((req, res) => { void handler(req, res); });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
  const unsubscribe = runtime.onEvent(event => {
    if (!sockets.clients.size) return;
    const payload = JSON.stringify(event);
    for (const socket of sockets.clients) {
      if (socket.bufferedAmount > 4 * 1024 * 1024) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) socket.send(payload);
    }
  });
  sockets.on("connection", socket => {
    socket.on("error", () => {});
    socket.on("message", (data, binary) => {
      if (binary || closing) return;
      try {
        const input = record(JSON.parse(data.toString()), "WebSocket message");
        const event: ClientEvent = input.type === "terminal.input" ? terminalInput(input, "WebSocket message")
          : terminalResize(input, "WebSocket message");
        runtime.handleClientEvent(event);
      } catch { /* The terminal may have exited since the client sent the event. */ }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => { socket.destroy(); });
    try {
      const url = requestUrl(req);
      const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      if (url.pathname !== API_ROUTES.ws) return void reject("404 Not Found");
      const token = bearer(req) ?? url.searchParams.get("token");
      if (!sameToken(options.authToken, token)) return void reject("401 Unauthorized");
      if (closing) return void reject("503 Service Unavailable");
      sockets.handleUpgrade(req, socket, head, ws => sockets.emit("connection", ws, req));
    } catch { socket.destroy(); }
  });

  let closeTask: Promise<void> | undefined;
  const close = () => closeTask ??= (async () => {
    closing = true;
    unsubscribe();
    for (const socket of sockets.clients) socket.terminate();
    const httpClosed = new Promise<void>((resolve, reject) => {
      server.close(error => {
        if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
        else resolve();
      });
      server.closeAllConnections();
    });
    const wsClosed = new Promise<void>(resolve => { sockets.close(() => resolve()); });
    const cleanup = await Promise.allSettled([httpClosed, wsClosed, runtime.shutdown()]);
    const failed = cleanup.find(result => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  })();
  return { server, close };
}
