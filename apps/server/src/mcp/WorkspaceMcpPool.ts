// oxlint-disable effecttsgo/node-builtin-import -- stdio MCP hosts manage external child processes.
// oxlint-disable effecttsgo/global-timers -- Node child-process I/O timeouts live outside Effect fibers.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import {
  mcpServerVariableRecord,
  type McpHttpTransport,
  type McpServerName,
  type ProjectId,
  type ResolvedMcpServer,
  type ServerSettings,
  type ThreadId,
  type WorkspaceMcpServerState,
} from "@t3tools/contracts";
import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { agentTools, resolveAgentTools } from "./resolveAgentTools.ts";

export const WORKSPACE_MCP_PATH_PREFIX = "/mcp/ws/";
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const REQUEST_TIMEOUT_MS = 120_000;

export interface WorkspaceMcpRouteInput {
  readonly enabled: boolean;
  readonly projectId: ProjectId | null;
  readonly workspaceRoot: string | null;
  readonly threadId: ThreadId;
  readonly credentialId: string;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  readonly tools: McpProviderSessionTools;
}

export interface WorkspaceMcpStdioRequestInput {
  readonly projectId: ProjectId;
  readonly serverName: McpServerName;
  readonly credentialId: string;
  readonly method: "GET" | "POST" | "DELETE";
  readonly sessionIdHeader?: string | undefined;
  readonly body?: Uint8Array | undefined;
  readonly fallbackServer?: ResolvedMcpServer | undefined;
  readonly fallbackWorkspaceRoot?: string | null | undefined;
}

export interface WorkspaceMcpStdioResponse {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

interface JsonRpcMessage {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

interface PendingRequest {
  readonly resolve: (message: JsonRpcMessage) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface WorkspaceStdioMcpHost {
  readonly projectId: ProjectId;
  readonly serverName: McpServerName;
  readonly server: ResolvedMcpServer;
  readonly workspaceRoot: string | null;
  readonly isWin32: boolean;
  readonly configHash: string;
  readonly ended: Deferred.Deferred<void>;
  readonly sessions: Map<string, string>;
  readonly requests: Map<number, PendingRequest>;
  readonly requestSessions: Map<string, number>;
  readonly nextRequestId: { value: number };
  startPromise?: Promise<JsonRpcMessage> | undefined;
  child?: NodeChildProcess.ChildProcessWithoutNullStreams | undefined;
  status: WorkspaceMcpServerState["status"];
  startedAt?: string | undefined;
  lastError?: string | undefined;
  toolCount?: number | undefined;
  disposed: boolean;
}

interface WorkspaceHttpBinding {
  readonly projectId: ProjectId;
  readonly serverName: McpServerName;
  readonly server: ResolvedMcpServer;
  readonly workspaceRoot: string | null;
  readonly configHash: string;
  readonly ended: Deferred.Deferred<void>;
  readonly sessions: Set<string>;
  disposed: boolean;
}

type WorkspaceBinding = WorkspaceStdioMcpHost | WorkspaceHttpBinding;

const isStdioHost = (binding: WorkspaceBinding): binding is WorkspaceStdioMcpHost =>
  binding.server.transport.type === "stdio";

const keyOf = (projectId: ProjectId, serverName: McpServerName): string =>
  `${projectId}:${serverName}`;

const encodeJsonText = (value: unknown): string => JSON.stringify(value);

const stableHash = (
  workspaceRoot: string | null,
  transport: ResolvedMcpServer["transport"],
): string =>
  NodeCrypto.createHash("sha256")
    .update(encodeJsonText({ workspaceRoot, transport }))
    .digest("hex");

const safeEnvironmentNames = [
  "PATH",
  "Path",
  "HOME",
  "USERPROFILE",
  "USER",
  "USERNAME",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TEMP",
  "TMP",
  "XDG_RUNTIME_DIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "SYSTEMROOT",
  "SystemRoot",
  "COMSPEC",
  "ComSpec",
  "WINDIR",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
  "WSL_DISTRO_NAME",
  "WSL_INTEROP",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
] as const;

export const buildSanitizedMcpEnv = (
  variables: Parameters<typeof mcpServerVariableRecord>[0],
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const name of safeEnvironmentNames) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  if (Array.isArray(variables)) Object.assign(env, mcpServerVariableRecord(variables));
  return env;
};

const rpcError = (id: string | number | null, code: number, message: string): JsonRpcMessage => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

const parseBody = (
  body: Uint8Array | undefined,
): JsonRpcMessage | ReadonlyArray<JsonRpcMessage> => {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body ?? new Uint8Array()));
    if (Array.isArray(parsed)) return parsed as ReadonlyArray<JsonRpcMessage>;
    if (parsed !== null && typeof parsed === "object") return parsed as JsonRpcMessage;
    return rpcError(null, -32600, "Invalid Request");
  } catch {
    return rpcError(null, -32700, "Parse error");
  }
};

const makeHost = (
  projectId: ProjectId,
  serverName: McpServerName,
  server: ResolvedMcpServer,
  workspaceRoot: string | null,
  isWin32: boolean,
  ended: Deferred.Deferred<void>,
): WorkspaceStdioMcpHost => ({
  projectId,
  serverName,
  server,
  workspaceRoot,
  isWin32,
  configHash: stableHash(workspaceRoot, server.transport),
  ended,
  sessions: new Map<string, string>(),
  requests: new Map<number, PendingRequest>(),
  requestSessions: new Map<string, number>(),
  nextRequestId: { value: 1 },
  status: "idle",
  disposed: false,
});

const rejectPending = (host: WorkspaceStdioMcpHost, error: Error) => {
  for (const pending of host.requests.values()) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
  host.requests.clear();
  host.requestSessions.clear();
};

const signalProcessGroup = (
  child: NodeChildProcess.ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals,
  isWin32: boolean,
) => {
  if (isWin32) {
    child.kill();
    return;
  }
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child signal if the process group already exited.
    }
  }
  child.kill(signal);
};

const teardownHost = async (host: WorkspaceStdioMcpHost): Promise<void> => {
  if (host.disposed) return;
  host.disposed = true;
  host.status = "stopped";
  host.startPromise = undefined;
  rejectPending(host, new Error("MCP server stopped"));
  const child = host.child;
  if (child !== undefined && child.exitCode === null && !child.killed) {
    signalProcessGroup(child, "SIGTERM", host.isWin32);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (child.exitCode === null) {
          signalProcessGroup(child, "SIGKILL", host.isWin32);
        }
        resolve();
      }, 1_500);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
};

const sendToHost = (
  host: WorkspaceStdioMcpHost,
  message: JsonRpcMessage,
): Promise<JsonRpcMessage> => {
  const child = host.child;
  if (child === undefined || child.stdin.destroyed) {
    return Promise.reject(new Error("MCP server is unavailable"));
  }
  const id = message.id;
  if (typeof id !== "number") {
    return Promise.reject(new Error("Internal MCP request id must be numeric"));
  }
  return new Promise<JsonRpcMessage>((resolve, reject) => {
    const timer = setTimeout(() => {
      host.requests.delete(id);
      reject(new Error("MCP request timed out"));
    }, REQUEST_TIMEOUT_MS);
    host.requests.set(id, { resolve, reject, timer });
    child.stdin.write(`${encodeJsonText(message)}\n`, (error) => {
      if (error != null) {
        clearTimeout(timer);
        host.requests.delete(id);
        reject(error);
      }
    });
  });
};

const startHost = async (
  host: WorkspaceStdioMcpHost,
  protocolVersion = DEFAULT_PROTOCOL_VERSION,
): Promise<JsonRpcMessage> => {
  const transport = host.server.transport;
  if (transport.type !== "stdio") throw new Error("Workspace stdio host requires stdio transport");
  host.status = "starting";
  const child = NodeChildProcess.spawn(transport.command, transport.args, {
    cwd: host.workspaceRoot ?? undefined,
    stdio: ["pipe", "pipe", "pipe"],
    detached: !host.isWin32,
    env: buildSanitizedMcpEnv(transport.env),
  });
  host.child = child;
  host.startedAt = DateTime.formatIso(DateTime.nowUnsafe());
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer | string) => {
    stdout += chunk.toString();
    for (;;) {
      const newline = stdout.indexOf("\n");
      if (newline < 0) break;
      const line = stdout.slice(0, newline).trim();
      stdout = stdout.slice(newline + 1);
      if (line.length === 0) continue;
      try {
        const response = JSON.parse(line) as JsonRpcMessage;
        if (typeof response.id === "number") {
          const pending = host.requests.get(response.id);
          if (pending !== undefined) {
            clearTimeout(pending.timer);
            host.requests.delete(response.id);
            pending.resolve(response);
          }
        }
      } catch {
        host.lastError = "MCP server returned invalid JSON";
      }
    }
  });
  child.stderr.on("data", () => undefined);
  child.on("error", (error) => {
    host.lastError = error.message;
    host.status = "failed";
    host.startPromise = undefined;
    rejectPending(host, error);
  });
  child.on("exit", (code, signal) => {
    if (!host.disposed) {
      host.status = "failed";
      host.startPromise = undefined;
      host.lastError = `MCP server exited (${code ?? signal ?? "unknown"})`;
      rejectPending(host, new Error(host.lastError));
    }
  });

  const id = host.nextRequestId.value++;
  const response = await sendToHost(host, {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: { protocolVersion, capabilities: {}, clientInfo: { name: "t3-code", version: "1" } },
  });
  if (response.error !== undefined) throw new Error("MCP initialize failed");
  child.stdin.write(`${encodeJsonText({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  host.status = "running";
  return response;
};

interface ProcessedMessage {
  readonly response?: JsonRpcMessage;
  readonly sessionId?: string;
}

const ensureStarted = (
  host: WorkspaceStdioMcpHost,
  protocolVersion?: string,
): Promise<JsonRpcMessage> => {
  if (host.startPromise === undefined) {
    host.startPromise = startHost(host, protocolVersion ?? DEFAULT_PROTOCOL_VERSION).catch(
      (error) => {
        host.startPromise = undefined;
        throw error;
      },
    );
  }
  return host.startPromise;
};

const processMessage = async (
  host: WorkspaceStdioMcpHost,
  credentialId: string,
  sessionId: string | undefined,
  message: JsonRpcMessage,
): Promise<ProcessedMessage> => {
  if (message.method === "notifications/initialized") return {};
  if (message.method === "notifications/cancelled") {
    const requestId =
      typeof message.params === "object" && message.params !== null && "requestId" in message.params
        ? (message.params as { requestId?: string | number }).requestId
        : undefined;
    const remapped =
      requestId === undefined || sessionId === undefined
        ? undefined
        : host.requestSessions.get(`${sessionId}|${String(requestId)}`);
    if (remapped !== undefined && host.child !== undefined) {
      host.child.stdin.write(
        `${encodeJsonText({
          ...message,
          params: { ...(message.params as object), requestId: remapped },
        })}\n`,
      );
    }
    return {};
  }
  if (message.method === "initialize") {
    const protocolVersion =
      typeof message.params === "object" &&
      message.params !== null &&
      "protocolVersion" in message.params &&
      typeof (message.params as { protocolVersion?: unknown }).protocolVersion === "string"
        ? (message.params as { protocolVersion: string }).protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
    const initialized = await ensureStarted(host, protocolVersion);
    const freshSessionId = NodeCrypto.randomUUID();
    host.sessions.set(freshSessionId, credentialId);
    return { response: { ...initialized, id: message.id ?? null }, sessionId: freshSessionId };
  }
  if (sessionId !== undefined && host.sessions.get(sessionId) !== credentialId) {
    return { response: rpcError(message.id ?? null, -32600, "Invalid MCP session") };
  }
  if (message.id === undefined) return {};
  await ensureStarted(host);
  const internalId = host.nextRequestId.value++;
  const sessionRequestKey =
    sessionId === undefined ? undefined : `${sessionId}|${String(message.id)}`;
  if (sessionRequestKey !== undefined) host.requestSessions.set(sessionRequestKey, internalId);
  try {
    const response = await sendToHost(host, { ...message, id: internalId });
    if (
      message.method === "tools/list" &&
      typeof response.result === "object" &&
      response.result !== null &&
      Array.isArray((response.result as { tools?: unknown }).tools)
    ) {
      host.toolCount = (response.result as { tools: unknown[] }).tools.length;
    }
    return { response: { ...response, id: message.id } };
  } finally {
    if (sessionRequestKey !== undefined) host.requestSessions.delete(sessionRequestKey);
  }
};

export interface WorkspaceMcpHttpRoute {
  readonly upstream: { readonly name: McpServerName; readonly transport: McpHttpTransport };
  readonly ended: Effect.Effect<void>;
  readonly active: Effect.Effect<boolean>;
  readonly ownsSession: (sessionId: string) => boolean;
  readonly claimSession: (sessionId: string) => void;
  readonly dropSession: (sessionId: string) => void;
}

export class WorkspaceMcpPool extends Context.Service<
  WorkspaceMcpPool,
  {
    readonly route: (input: WorkspaceMcpRouteInput) => Effect.Effect<McpProviderSessionTools>;
    readonly handleStdioRequest: (
      input: WorkspaceMcpStdioRequestInput,
    ) => Effect.Effect<WorkspaceMcpStdioResponse>;
    readonly resolveHttpRoute: (
      projectId: ProjectId,
      serverName: McpServerName,
      fallbackServer?: ResolvedMcpServer | undefined,
    ) => Effect.Effect<WorkspaceMcpHttpRoute | undefined>;
    readonly listWorkspaceStatus: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<WorkspaceMcpServerState>>;
    readonly restartServer: (
      projectId: ProjectId,
      serverName: McpServerName,
    ) => Effect.Effect<void>;
    readonly stopServer: (projectId: ProjectId, serverName: McpServerName) => Effect.Effect<void>;
    readonly stopWorkspace: (projectId: ProjectId) => Effect.Effect<void>;
    readonly reconcileSettings: (settings: ServerSettings) => Effect.Effect<void>;
  }
>()("t3/mcp/WorkspaceMcpPool") {}

const make = Effect.acquireRelease(
  Effect.gen(function* () {
    const platform = Option.getOrElse(
      yield* Effect.serviceOption(HostProcess.Platform),
      () => "linux" as const,
    );
    const isWin32 = platform === "win32";
    const bindings = new Map<string, WorkspaceBinding>();
    const disposeBindingSafe = (binding: WorkspaceBinding) => {
      binding.disposed = true;
      Deferred.doneUnsafe(binding.ended, Exit.void);
      if (isStdioHost(binding)) void teardownHost(binding);
    };
    const upsert = (
      projectId: ProjectId,
      server: ResolvedMcpServer,
      workspaceRoot: string | null,
    ) => {
      const key = keyOf(projectId, server.name);
      const hash = stableHash(workspaceRoot, server.transport);
      const previous = bindings.get(key);
      if (
        previous !== undefined &&
        (previous.configHash !== hash || previous.workspaceRoot !== workspaceRoot)
      ) {
        disposeBindingSafe(previous);
        bindings.delete(key);
      }
      if (bindings.has(key)) return bindings.get(key)!;
      const ended = Deferred.makeUnsafe<void>();
      const binding: WorkspaceBinding =
        server.transport.type === "stdio"
          ? makeHost(projectId, server.name, server, workspaceRoot, isWin32, ended)
          : {
              projectId,
              serverName: server.name,
              server,
              workspaceRoot,
              configHash: hash,
              ended,
              sessions: new Set<string>(),
              disposed: false,
            };
      bindings.set(key, binding);
      return binding;
    };
    const stop = (projectId: ProjectId, serverName: McpServerName) => {
      const key = keyOf(projectId, serverName);
      const binding = bindings.get(key);
      if (binding === undefined) return;
      bindings.delete(key);
      disposeBindingSafe(binding);
    };
    const ensureFallback = (input: {
      readonly projectId: ProjectId;
      readonly serverName: McpServerName;
      readonly fallbackServer?: ResolvedMcpServer | undefined;
      readonly fallbackWorkspaceRoot?: string | null | undefined;
    }) => {
      const existing = bindings.get(keyOf(input.projectId, input.serverName));
      if (existing !== undefined) return existing;
      if (input.fallbackServer === undefined) return undefined;
      return upsert(input.projectId, input.fallbackServer, input.fallbackWorkspaceRoot ?? null);
    };

    const handleStdioRequest = Effect.fn("WorkspaceMcpPool.handleStdioRequest")(function* (
      input: WorkspaceMcpStdioRequestInput,
    ) {
      if (input.method === "GET") return { status: 405, headers: { allow: "POST, DELETE" } };
      const binding = ensureFallback(input);
      if (binding === undefined || !isStdioHost(binding)) return { status: 404 };
      if (input.method === "DELETE") {
        if (
          input.sessionIdHeader !== undefined &&
          binding.sessions.get(input.sessionIdHeader) === input.credentialId
        ) {
          binding.sessions.delete(input.sessionIdHeader);
        }
        return { status: 204 };
      }
      const parsed = parseBody(input.body);
      if (Array.isArray(parsed)) {
        const responses: JsonRpcMessage[] = [];
        for (const message of parsed) {
          const result = yield* Effect.promise(() =>
            processMessage(binding, input.credentialId, input.sessionIdHeader, message),
          );
          if (result.response !== undefined) responses.push(result.response);
        }
        return {
          status: 200,
          headers: { "content-type": "application/json", "cache-control": "no-store" },
          body: encodeJsonText(responses),
        };
      }
      const single = parsed as JsonRpcMessage;
      if (single.error !== undefined && single.id === null) {
        return {
          status: 400,
          headers: { "content-type": "application/json" },
          body: encodeJsonText(single),
        };
      }
      const result = yield* Effect.promise(() =>
        processMessage(binding, input.credentialId, input.sessionIdHeader, single),
      );
      if (result.response === undefined) return { status: 202 };
      return {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          ...(result.sessionId === undefined ? {} : { "mcp-session-id": result.sessionId }),
        },
        body: encodeJsonText(result.response),
      };
    });

    const service = WorkspaceMcpPool.of({
      route: Effect.fn("WorkspaceMcpPool.route")((input) =>
        Effect.sync(() => {
          if (!input.enabled || input.projectId === null) return input.tools;
          const rewritten = input.tools.servers.map((server) => {
            if (server.sharing === "session") return server;
            upsert(input.projectId!, server, input.workspaceRoot);
            return {
              name: server.name,
              transport: {
                type: "http" as const,
                url: `${input.endpoint.replace(/\/$/, "")}/ws/${server.name}`,
                headers: [
                  {
                    name: "Authorization",
                    value: input.authorizationHeader,
                    sensitive: true,
                  },
                ],
              },
              sharing: "workspace" as const,
            };
          });
          return agentTools(
            rewritten,
            input.tools.disabledSkills,
            input.tools.disabledAgentMcpServers,
          );
        }),
      ),
      handleStdioRequest,
      resolveHttpRoute: Effect.fn("WorkspaceMcpPool.resolveHttpRoute")(
        (projectId, serverName, fallbackServer) =>
          Effect.sync(() => {
            const binding = ensureFallback({ projectId, serverName, fallbackServer });
            if (binding === undefined) return undefined;
            const transport = binding.server.transport;
            if (transport.type !== "http") return undefined;
            const httpBinding = binding as WorkspaceHttpBinding;
            return {
              upstream: { name: serverName, transport },
              ended: Deferred.await(httpBinding.ended),
              active: Deferred.isDone(httpBinding.ended).pipe(Effect.map((done) => !done)),
              ownsSession: (sessionId: string) => httpBinding.sessions.has(sessionId),
              claimSession: (sessionId: string) => void httpBinding.sessions.add(sessionId),
              dropSession: (sessionId: string) => void httpBinding.sessions.delete(sessionId),
            } satisfies WorkspaceMcpHttpRoute;
          }),
      ),
      listWorkspaceStatus: Effect.fn("WorkspaceMcpPool.listWorkspaceStatus")((projectId) =>
        Effect.sync(() => {
          const states: WorkspaceMcpServerState[] = [];
          for (const binding of bindings.values()) {
            if (binding.projectId !== projectId) continue;
            const stdio = isStdioHost(binding);
            states.push({
              name: binding.serverName,
              transportType: binding.server.transport.type,
              sharing: "workspace",
              status: stdio ? binding.status : binding.disposed ? "stopped" : "idle",
              activeClients: binding.sessions.size,
              ...(stdio && binding.toolCount !== undefined ? { toolCount: binding.toolCount } : {}),
              ...(stdio && binding.child?.pid !== undefined ? { pid: binding.child.pid } : {}),
              ...(stdio && binding.startedAt !== undefined ? { startedAt: binding.startedAt } : {}),
              ...(stdio && binding.lastError !== undefined ? { lastError: binding.lastError } : {}),
            });
          }
          return states;
        }),
      ),
      restartServer: Effect.fn("WorkspaceMcpPool.restartServer")((projectId, serverName) =>
        Effect.sync(() => {
          const binding = bindings.get(keyOf(projectId, serverName));
          if (binding === undefined) return;
          const server = binding.server;
          const root = binding.workspaceRoot;
          stop(projectId, serverName);
          upsert(projectId, server, root);
        }),
      ),
      stopServer: Effect.fn("WorkspaceMcpPool.stopServer")((projectId, serverName) =>
        Effect.sync(() => {
          stop(projectId, serverName);
        }),
      ),
      stopWorkspace: Effect.fn("WorkspaceMcpPool.stopWorkspace")((projectId) =>
        Effect.sync(() => {
          const toStop: Array<McpServerName> = [];
          for (const binding of bindings.values()) {
            if (binding.projectId === projectId) toStop.push(binding.serverName);
          }
          for (const name of toStop) stop(projectId, name);
        }),
      ),
      reconcileSettings: Effect.fn("WorkspaceMcpPool.reconcileSettings")((settings) =>
        Effect.sync(() => {
          const toStop: Array<readonly [ProjectId, McpServerName]> = [];
          for (const binding of bindings.values()) {
            const resolved = resolveAgentTools(settings, binding.projectId).servers.find(
              (server) => server.name === binding.serverName,
            );
            if (
              resolved === undefined ||
              resolved.sharing === "session" ||
              stableHash(binding.workspaceRoot, resolved.transport) !== binding.configHash
            ) {
              toStop.push([binding.projectId, binding.serverName]);
            }
          }
          for (const [projectId, name] of toStop) stop(projectId, name);
        }),
      ),
    });
    return {
      service,
      dispose: () => {
        const active = Array.from(bindings.values());
        bindings.clear();
        for (const binding of active) disposeBindingSafe(binding);
      },
    };
  }),
  ({ dispose }) => Effect.sync(() => dispose()),
).pipe(Effect.map(({ service }) => service));

export const layer = Layer.effect(WorkspaceMcpPool, make);
