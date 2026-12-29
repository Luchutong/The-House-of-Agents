// oxlint-disable effecttsgo/node-builtin-import -- the fixture uses a real temporary stdio process.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as WorkspaceMcpPool from "./WorkspaceMcpPool.ts";

const serverSource = `
let count = 0;
process.stdin.setEncoding("utf8");
process.stdin.resume();
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  while (buffer.includes("\\n")) {
    const line = buffer.slice(0, buffer.indexOf("\\n"));
    buffer = buffer.slice(buffer.indexOf("\\n") + 1);
    if (!line) continue;
    const request = JSON.parse(line);
    if (request.method === "notifications/initialized") continue;
    let result = {};
    if (request.method === "initialize") result = { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "fixture", version: "1" } };
    if (request.method === "tools/list") result = { tools: [{ name: "increment" }, { name: "get_state" }] };
    if (request.method === "tools/call") {
      if (request.params.name === "increment") count += 1;
      result = { content: [{ type: "text", text: JSON.stringify({ pid: process.pid, cwd: process.cwd(), count, leakedApiKey: process.env.ANTHROPIC_API_KEY ?? null, customVar: process.env.TEST_MCP_VAR ?? null }) }] };
    }
    if (request.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");
  }
});
setInterval(() => {}, 1000);
`;

const makeServer = (script: string) => ({
  name: "fixture",
  transport: {
    type: "stdio" as const,
    command: process.execPath,
    args: [script],
    env: [{ name: "TEST_MCP_VAR", value: "configured", sensitive: false }],
  },
});

describe("WorkspaceMcpPool", () => {
  let tempDir: string;
  let script: string;

  beforeEach(async () => {
    tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "workspace-mcp-"));
    script = NodePath.join(tempDir, "server.mjs");
    await NodeFSP.writeFile(script, serverSource);
    process.env.ANTHROPIC_API_KEY = "host-secret";
    process.env.OPENAI_API_KEY = "host-secret";
  });

  afterEach(async () => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    await NodeFSP.rm(tempDir, { recursive: true, force: true });
  });

  it.effect("isolates workspace processes while sharing a process within a workspace", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const pool = yield* WorkspaceMcpPool.WorkspaceMcpPool;
        const dirA = NodePath.join(tempDir, "ws-a");
        const dirB = NodePath.join(tempDir, "ws-b");
        yield* Effect.promise(() =>
          Promise.all([
            NodeFSP.mkdir(dirA, { recursive: true }),
            NodeFSP.mkdir(dirB, { recursive: true }),
          ]),
        );
        const serverA = makeServer(script);
        const serverB = makeServer(script);
        yield* pool.route({
          enabled: true,
          projectId: ProjectId.make("proj-a"),
          workspaceRoot: dirA,
          threadId: "thread-a" as never,
          credentialId: "cred-a",
          endpoint: "http://127.0.0.1:1/mcp",
          authorizationHeader: "Bearer a",
          tools: { servers: [serverA], disabledSkills: [], fingerprint: "" },
        });
        yield* pool.route({
          enabled: true,
          projectId: ProjectId.make("proj-b"),
          workspaceRoot: dirB,
          threadId: "thread-b" as never,
          credentialId: "cred-b",
          endpoint: "http://127.0.0.1:1/mcp",
          authorizationHeader: "Bearer b",
          tools: { servers: [serverB], disabledSkills: [], fingerprint: "" },
        });
        const request = (
          projectId: string,
          credentialId: string,
          body: unknown,
          sessionId?: string,
        ) =>
          pool.handleStdioRequest({
            projectId: ProjectId.make(projectId),
            serverName: "fixture",
            credentialId,
            method: "POST",
            sessionIdHeader: sessionId,
            body: new TextEncoder().encode(JSON.stringify(body)),
            fallbackServer: makeServer(script),
            fallbackWorkspaceRoot: projectId === "proj-a" ? dirA : dirB,
          });
        const initA = yield* request("proj-a", "cred-a", {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26" },
        });
        const sessionA = initA.headers?.["mcp-session-id"];
        const initA2 = yield* request("proj-a", "cred-b", {
          jsonrpc: "2.0",
          id: 2,
          method: "initialize",
          params: {},
        });
        const sessionA2 = initA2.headers?.["mcp-session-id"];
        const initB = yield* request("proj-b", "cred-c", {
          jsonrpc: "2.0",
          id: 3,
          method: "initialize",
          params: {},
        });
        const sessionB = initB.headers?.["mcp-session-id"];
        expect(sessionA).toBeTruthy();
        expect(sessionA2).toBeTruthy();
        expect(sessionB).toBeTruthy();

        const call = (
          projectId: string,
          credentialId: string,
          sessionId: string,
          id: number,
          name: string,
        ) =>
          Effect.gen(function* () {
            const response = yield* request(
              projectId,
              credentialId,
              { jsonrpc: "2.0", id, method: "tools/call", params: { name } },
              sessionId,
            );
            return JSON.parse(JSON.parse(response.body ?? "{}").result.content[0].text) as {
              pid: number;
              cwd: string;
              count: number;
              leakedApiKey: string | null;
              customVar: string | null;
            };
          });
        const first = yield* call("proj-a", "cred-a", sessionA!, 4, "increment");
        const second = yield* call("proj-a", "cred-b", sessionA2!, 5, "increment");
        const other = yield* call("proj-b", "cred-c", sessionB!, 6, "increment");
        expect(second.pid).toBe(first.pid);
        expect(second.count).toBe(2);
        expect(other.pid).not.toBe(first.pid);
        expect(other.count).toBe(1);
        expect(first.cwd).toBe(dirA);
        expect(other.cwd).toBe(dirB);
        expect(first.leakedApiKey).toBeNull();
        expect(first.customVar).toBe("configured");

        yield* request(
          "proj-a",
          "cred-a",
          { jsonrpc: "2.0", method: "notifications/initialized" },
          sessionA,
        );
        const deleted = yield* pool.handleStdioRequest({
          projectId: ProjectId.make("proj-a"),
          serverName: "fixture",
          credentialId: "cred-a",
          method: "DELETE",
          sessionIdHeader: sessionA,
        });
        expect(deleted.status).toBe(204);
        const afterDelete = yield* call("proj-a", "cred-b", sessionA2!, 7, "increment");
        expect(afterDelete.count).toBe(3);

        yield* pool.stopWorkspace(ProjectId.make("proj-a"));
        const statuses = yield* pool.listWorkspaceStatus(ProjectId.make("proj-b"));
        expect(statuses).toHaveLength(1);
        yield* pool.stopWorkspace(ProjectId.make("proj-b"));
      }).pipe(Effect.provide(WorkspaceMcpPool.layer)),
    ),
  );

  it.effect("reconciles a disabled server", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const pool = yield* WorkspaceMcpPool.WorkspaceMcpPool;
        yield* pool.route({
          enabled: true,
          projectId: ProjectId.make("proj-a"),
          workspaceRoot: tempDir,
          threadId: "thread-a" as never,
          credentialId: "cred-a",
          endpoint: "http://127.0.0.1:1/mcp",
          authorizationHeader: "Bearer a",
          tools: { servers: [makeServer(script)], disabledSkills: [], fingerprint: "" },
        });
        yield* pool.reconcileSettings({ ...DEFAULT_SERVER_SETTINGS, mcpServers: {} });
        expect(yield* pool.listWorkspaceStatus(ProjectId.make("proj-a"))).toEqual([]);
      }).pipe(Effect.provide(WorkspaceMcpPool.layer)),
    ),
  );
});
