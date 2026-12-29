import { mcpServerVariableRecord } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { requestUrl } from "../requestUrl.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as WorkspaceMcpPool from "./WorkspaceMcpPool.ts";
import { resolveAgentTools } from "./resolveAgentTools.ts";

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const SESSION_HEADER = "mcp-session-id";

class RequestTooLarge {
  readonly _tag = "RequestTooLarge";
}

const refuse = (status: number, error: string, message: string) =>
  HttpServerResponse.jsonUnsafe(
    { error, message },
    { status, headers: { "cache-control": "no-store" } },
  );

const readBounded = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.suspend(() => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    return request.stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.suspend(() => {
          size += chunk.byteLength;
          if (size > MAX_REQUEST_BYTES) return Effect.fail(new RequestTooLarge());
          chunks.push(chunk);
          return Effect.void;
        }),
      ),
      Effect.map(() => {
        const body = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return body;
      }),
    );
  });

const makeHandler = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const pool = yield* WorkspaceMcpPool.WorkspaceMcpPool;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const client = yield* HttpClient.HttpClient;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const projects = yield* Effect.serviceOption(ProjectService.ProjectService);

  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const url = requestUrl(request);
    if (Option.isNone(url)) return HttpServerResponse.empty({ status: 400 });
    const name = url.value.pathname.slice(WorkspaceMcpPool.WORKSPACE_MCP_PATH_PREFIX.length);
    if (name.length === 0 || name.includes("/")) return HttpServerResponse.empty({ status: 404 });
    const method = request.method;
    if (method !== "POST" && method !== "GET" && method !== "DELETE") {
      return HttpServerResponse.empty({ status: 405, headers: { allow: "GET, POST, DELETE" } });
    }

    const bearer = parseBearerToken(request) ?? "";
    const scope = yield* registry.resolve(bearer);
    if (scope === undefined || scope.thread.threadId === undefined) {
      return refuse(401, "invalid_mcp_credential", "A valid T3 Code MCP credential is required.");
    }
    const thread = yield* projections.getThreadShell(scope.thread.threadId);
    if (thread === null || thread.projectId === null) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const currentSettings = yield* settings.getSettings;
    const allowedTools = resolveAgentTools(
      currentSettings,
      thread.projectId,
      thread.toolOverrides,
      {
        subagentMcpScope: thread.subagentMcpScope,
      },
    );
    const server = allowedTools.servers.find((candidate) => candidate.name === name);
    if (server === undefined) {
      return refuse(
        403,
        "workspace_mcp_unauthorized",
        `MCP server '${name}' is not authorized for this workspace.`,
      );
    }
    const workspaceRoot = Option.isSome(projects)
      ? (Option.getOrUndefined(yield* projects.value.getById(thread.projectId))?.workspaceRoot ??
        null)
      : null;
    const sessionId = request.headers[SESSION_HEADER];

    if (server.transport.type === "stdio") {
      let body: Uint8Array | undefined;
      if (method === "POST") {
        const declared = Number(request.headers["content-length"] ?? "0");
        if (declared > MAX_REQUEST_BYTES) return HttpServerResponse.empty({ status: 413 });
        body = yield* readBounded(request).pipe(
          Effect.catchTags({ RequestTooLarge: () => Effect.undefined }),
        );
        if (body === undefined) return HttpServerResponse.empty({ status: 413 });
      }
      const response = yield* pool.handleStdioRequest({
        projectId: thread.projectId,
        serverName: server.name,
        credentialId: scope.thread.providerSessionId,
        method,
        sessionIdHeader: sessionId,
        body,
        fallbackServer: server,
        fallbackWorkspaceRoot: workspaceRoot,
      });
      return response.body === undefined
        ? HttpServerResponse.empty({ status: response.status, headers: response.headers })
        : HttpServerResponse.text(response.body, {
            status: response.status,
            headers: response.headers,
          });
    }

    const route = yield* pool.resolveHttpRoute(thread.projectId, server.name, server);
    if (route === undefined) return HttpServerResponse.empty({ status: 404 });
    if (sessionId !== undefined && !route.ownsSession(sessionId)) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const forwarded: Record<string, string> = {};
    for (const [header, value] of Object.entries(request.headers)) {
      if (
        value !== undefined &&
        (header === "accept" ||
          header === "content-type" ||
          header === "last-event-id" ||
          (header.startsWith("mcp-") && header !== SESSION_HEADER))
      ) {
        forwarded[header] = value;
      }
    }
    if (sessionId !== undefined) forwarded[SESSION_HEADER] = sessionId;
    let body: Uint8Array | undefined;
    if (method === "POST") {
      const declared = Number(request.headers["content-length"] ?? "0");
      if (declared > MAX_REQUEST_BYTES) return HttpServerResponse.empty({ status: 413 });
      body = yield* readBounded(request).pipe(
        Effect.catchTags({ RequestTooLarge: () => Effect.undefined }),
      );
      if (body === undefined) return HttpServerResponse.empty({ status: 413 });
    }
    const http = HttpClient.withScope(client);
    const token = yield* oauth.accessToken(server);
    const configured = Object.fromEntries(
      Object.entries(mcpServerVariableRecord(server.transport.headers)).filter(
        ([header]) => token === undefined || header.toLowerCase() !== "authorization",
      ),
    );
    let outgoing = HttpClientRequest.make(method)(server.transport.url).pipe(
      HttpClientRequest.setHeaders({ ...configured, ...forwarded }),
    );
    if (token !== undefined) {
      outgoing = HttpClientRequest.bearerToken(outgoing, token);
    }
    if (body !== undefined) {
      outgoing = HttpClientRequest.bodyUint8Array(
        outgoing,
        body,
        request.headers["content-type"] ?? "application/json",
      );
    }
    const response = yield* Effect.raceFirst(
      http.execute(outgoing).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.map((value) => ({ value })),
      ),
      route.ended.pipe(Effect.as(undefined)),
    );
    if (response === undefined) return HttpServerResponse.empty({ status: 404 });
    const issued = response.value.headers[SESSION_HEADER];
    if (issued !== undefined && response.value.status < 300) route.claimSession(issued);
    if (method === "DELETE" && sessionId !== undefined && response.value.status < 300) {
      route.dropSession(sessionId);
    }
    const headers: Record<string, string> = { "cache-control": "no-store, no-transform" };
    for (const [header, value] of Object.entries(response.value.headers)) {
      if (value !== undefined && (header === "content-type" || header.startsWith("mcp-"))) {
        headers[header] = value;
      }
    }
    return HttpServerResponse.stream(
      response.value.stream.pipe(Stream.interruptWhen(route.ended)),
      {
        status: response.value.status,
        headers,
        ...(headers["content-type"] ? { contentType: headers["content-type"] } : {}),
      },
    );
  }).pipe(
    Effect.orElseSucceed(() =>
      refuse(502, "mcp_upstream_unreachable", "The MCP server could not be reached."),
    ),
  );
});

const layerSettingsWatch = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const pool = yield* WorkspaceMcpPool.WorkspaceMcpPool;
    yield* settings.streamChanges.pipe(
      Stream.runForEach(pool.reconcileSettings),
      Effect.forkScoped,
    );
  }),
);

export const layer = Layer.mergeAll(
  Layer.unwrap(
    makeHandler.pipe(
      Effect.map((handler) =>
        HttpRouter.add("*", `${WorkspaceMcpPool.WORKSPACE_MCP_PATH_PREFIX}*`, handler),
      ),
    ),
  ),
  layerSettingsWatch,
).pipe(Layer.provide(FetchHttpClient.layer));
