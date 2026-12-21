import { API_ROUTES } from "@hoa/contracts";
import type * as C from "@hoa/contracts";
import { verifyReadinessProof } from "@hoa/desktop";
import { createHoaServer } from "@hoa/server";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  SAMPLE_MCP_SERVER_PATH,
  startMockAnthropicServer,
  startMockOpenAiServer,
  type MockAnthropicServer,
  type MockOpenAiServer,
} from "../fixtures/index.js";

type HoaServer = Awaited<ReturnType<typeof createHoaServer>>;

interface ApiClient {
  request<T>(path: string, init?: { method?: string; body?: unknown; auth?: boolean }): Promise<{ status: number; data: T }>;
  json<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T>;
  connectWs(): Promise<{
    ws: WebSocket;
    events: C.ServerEvent[];
    send: (event: C.ClientEvent) => void;
    close: () => Promise<void>;
  }>;
}

function makeClient(server: HoaServer): ApiClient {
  async function request<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}) {
    const response = await fetch(new URL(path, server.url), {
      method: init.method ?? "GET",
      headers: {
        ...(init.auth === false ? {} : { Authorization: `Bearer ${server.authToken}` }),
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await response.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = text;
    }
    return { status: response.status, data: data as T };
  }

  async function json<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await request<T>(path, init);
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} for ${init.method ?? "GET"} ${path}: ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async function connectWs() {
    const wsUrl = new URL(API_ROUTES.ws, server.url);
    wsUrl.protocol = "ws:";
    wsUrl.searchParams.set("token", server.authToken);
    const ws = new WebSocket(wsUrl);
    const events: C.ServerEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", raw => {
      try {
        events.push(JSON.parse(raw.toString("utf8")) as C.ServerEvent);
      } catch {
        // ignore malformed frames
      }
    });
    return {
      ws,
      events,
      send(event: C.ClientEvent) {
        ws.send(JSON.stringify(event));
      },
      async close() {
        if (ws.readyState === WebSocket.CLOSED) return;
        await new Promise<void>(resolve => {
          ws.once("close", () => resolve());
          ws.close();
        });
      },
    };
  }

  return { request, json, connectWs };
}

async function waitFor<T>(
  check: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  timeoutMs = 30_000,
  label = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function waitForSessionIdleOrError(
  client: ApiClient,
  sessionId: string,
  expectedMinMessages = 2,
  timeoutMs = 45_000,
): Promise<C.SessionDetailResponse> {
  return waitFor(async () => {
    const detail = await client.json<C.SessionDetailResponse>(`${API_ROUTES.sessions}/${sessionId}`);
    if (
      detail.messages.length >= expectedMinMessages &&
      (detail.session.status === "idle" ||
        detail.session.status === "completed_unread" ||
        detail.session.status === "error")
    ) {
      const lastAssistant = [...detail.messages].reverse().find(m => m.role === "assistant");
      if (!lastAssistant || lastAssistant.status !== "streaming") return detail;
    }
    return null;
  }, timeoutMs, `session ${sessionId} turn completion`);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

describe("The House of Agents — Section 8 Acceptance Criteria (E2E with real CLIs)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      try {
        await fn();
      } catch {
        // best effort cleanup
      }
    }
  });

  async function setupEnv() {
    const root = mkdtempSync(join(tmpdir(), "hoa-accept-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const hoaHome = join(root, "hoa-home");
    const wsADir = join(root, "task-alpha");
    const wsBDir = join(root, "task-beta");
    mkdirSync(wsADir, { recursive: true });
    mkdirSync(wsBDir, { recursive: true });
    writeFileSync(join(wsADir, "challenge.txt"), "CTF_CHALLENGE_ALPHA=1337\n");
    writeFileSync(join(wsBDir, "notes.txt"), "CTF_CHALLENGE_BETA=7331\n");

    const readinessSecret = randomBytes(32).toString("hex");
    const server = await createHoaServer({
      host: "127.0.0.1",
      port: 0,
      hoaHome,
      readinessSecret,
    });
    cleanups.push(() => server.close());

    return { root, hoaHome, wsADir, wsBDir, readinessSecret, server, client: makeClient(server) };
  }

  async function startAnthropic(opts: Parameters<typeof startMockAnthropicServer>[0] = {}): Promise<MockAnthropicServer> {
    const mock = await startMockAnthropicServer(opts);
    cleanups.push(() => mock.close());
    return mock;
  }

  async function startOpenAi(opts: Parameters<typeof startMockOpenAiServer>[0] = {}): Promise<MockOpenAiServer> {
    const mock = await startMockOpenAiServer(opts);
    cleanups.push(() => mock.close());
    return mock;
  }

  it("1. 干净环境: plain non-Git folder workspace, auth gate, desktop HMAC readiness, and isolated terminal", async () => {
    const { wsADir, readinessSecret, server, client } = await setupEnv();

    // Unauthenticated API access is rejected
    const unauth = await client.request(API_ROUTES.bootstrap, { auth: false });
    expect(unauth.status).toBe(401);

    // Desktop HMAC readiness proof works on loopback without bearer token
    const challenge = randomBytes(16).toString("hex");
    const readyRes = await client.request<{ ok: boolean; proof: string }>(
      `${API_ROUTES.readiness}?challenge=${challenge}`,
      { auth: false },
    );
    expect(readyRes.status).toBe(200);
    expect(readyRes.data.ok).toBe(true);
    expect(verifyReadinessProof(readinessSecret, challenge, readyRes.data.proof)).toBe(true);

    // Health confirms offline-safe mode and installed local CLIs
    const health = await client.json<C.EnvironmentHealth>(API_ROUTES.health);
    expect(health.onlineFeaturesDisabled).toBe(true);
    expect(health.agents.find(a => a.agentType === "claude-code")?.installed).toBe(true);
    expect(health.agents.find(a => a.agentType === "codex")?.installed).toBe(true);

    // Register a model secret to verify terminal env NEVER inherits it
    await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: {
        name: "Dummy Secret Check",
        baseUrl: "http://127.0.0.1:9999",
        protocol: "anthropic-messages",
        modelId: "dummy-model",
        apiKey: "sk-hoa-never-in-terminal-123456",
      } satisfies C.CreateModelConnectionInput,
    });

    // Create workspace on plain non-Git directory
    expect(existsSync(join(wsADir, ".git"))).toBe(false);
    const workspace = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Plain Folder A", rootPath: wsADir } satisfies C.CreateWorkspaceInput,
    });
    expect(workspace.rootPath).toBe(wsADir);

    // Browse files in plain directory
    const files = await client.json<C.WorkspaceFileListResponse>(`${API_ROUTES.workspaces}/${workspace.id}/files?path=`);
    expect(files.entries.map(e => e.name)).toContain("challenge.txt");
    const content = await client.json<C.WorkspaceFileContentResponse>(
      `${API_ROUTES.workspaces}/${workspace.id}/file-content?path=challenge.txt`,
    );
    expect(content.content).toContain("CTF_CHALLENGE_ALPHA=1337");

    // Open interactive terminal over WebSocket and verify cwd + absence of model API keys
    const wsConn = await client.connectWs();
    cleanups.push(() => wsConn.close());

    const terminal = await client.json<C.TerminalSessionInfo>(`${API_ROUTES.workspaces}/${workspace.id}/terminals`, {
      method: "POST",
      body: { title: "Term A" },
    });
    expect(terminal.alive).toBe(true);

    wsConn.send({
      type: "terminal.input",
      terminalId: terminal.id,
      data: "pwd; echo KEY_CHECK=$ANTHROPIC_API_KEY:$OPENAI_API_KEY:$HOA_MODEL_API_KEY; echo HOA_TERM_READY\n",
    });

    const termOutput = await waitFor(() => {
      const joined = wsConn.events
        .filter((e): e is Extract<C.ServerEvent, { type: "terminal.output" }> =>
          e.type === "terminal.output" && e.terminalId === terminal.id)
        .map(e => e.data)
        .join("");
      return joined.includes("HOA_TERM_READY") ? joined : null;
    }, 15_000, "terminal output");

    expect(termOutput).toContain(wsADir);
    expect(termOutput).toContain("KEY_CHECK=::");
    expect(termOutput).not.toContain("sk-hoa-never-in-terminal-123456");

    // Also verify built web UI is served locally with token injected
    const htmlRes = await fetch(server.url);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("The House of Agents");
    expect(html).toContain(`content="${server.authToken}"`);
  });

  it("2. 本地启动与零联网: offline startup, local history browsing, zero telemetry/cloud endpoints", async () => {
    const { hoaHome, wsADir, server, client } = await setupEnv();

    // Create group + workspace + session without any external model endpoint
    const group = await client.json<C.CompetitionGroup>(API_ROUTES.groups, {
      method: "POST",
      body: { name: "CTF 2026 Finals" },
    });
    const workspace = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Offline Task", rootPath: wsADir, groupId: group.id },
    });
    const session = await client.json<C.Session>(API_ROUTES.sessions, {
      method: "POST",
      body: { workspaceId: workspace.id, title: "Offline Notes" },
    });

    // Restart server against the same hoaHome and confirm local records remain readable offline
    await server.close();
    const restarted = await createHoaServer({ host: "127.0.0.1", port: 0, hoaHome });
    cleanups.push(() => restarted.close());
    const client2 = makeClient(restarted);
    const bootstrap = await client2.json<C.BootstrapSnapshot>(API_ROUTES.bootstrap);
    expect(bootstrap.environment.onlineFeaturesDisabled).toBe(true);
    expect(bootstrap.groups.some(g => g.id === group.id)).toBe(true);
    expect(bootstrap.workspaces.some(w => w.id === workspace.id)).toBe(true);
    expect(bootstrap.sessions.some(s => s.id === session.id)).toBe(true);
  });

  it("3. 模型直连与密钥脱敏: Claude Code (Anthropic Messages) + Codex (OpenAI Responses) streaming & MCP tool calls, protocol guard & secret redaction", async () => {
    const { hoaHome, wsADir, wsBDir, client } = await setupEnv();
    const anthropicKey = "sk-ant-hoa-direct-test-111111";
    const openaiKey = "sk-oai-hoa-direct-test-222222";
    const badKey = "sk-hoa-bad-secret-value-999999";

    const mockAnthropic = await startAnthropic({ serverTag: "direct-anthropic", expectedApiKey: anthropicKey });
    const mockOpenAi = await startOpenAi({ serverTag: "direct-openai", expectedApiKey: openaiKey });

    // Register MCP tool for direct roundtrip test
    const mcp = await client.json<C.McpServerDef>(API_ROUTES.mcpServers, {
      method: "POST",
      body: {
        name: "direct_probe",
        description: "Direct tool call verification",
        transport: "stdio",
        command: process.execPath,
        args: [SAMPLE_MCP_SERVER_PATH, "--marker", "DIRECT_ROUNDTRIP_OK", "--tool-name", "probe"],
      } satisfies C.CreateMcpServerInput,
    });

    // Register model connections
    const claudeModel = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: {
        name: "Mock Anthropic",
        baseUrl: mockAnthropic.baseUrl,
        protocol: "anthropic-messages",
        modelId: "ctf-claude-custom",
        apiKey: anthropicKey,
      } satisfies C.CreateModelConnectionInput,
    });
    const codexModel = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: {
        name: "Mock OpenAI Responses",
        baseUrl: `${mockOpenAi.baseUrl}/v1`,
        protocol: "openai-responses",
        modelId: "ctf-codex-custom",
        apiKey: openaiKey,
      } satisfies C.CreateModelConnectionInput,
    });
    const chatOnlyModel = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: {
        name: "Chat Completions Only",
        baseUrl: `${mockOpenAi.baseUrl}/v1`,
        protocol: "openai-chat-completions",
        modelId: "chat-only",
        apiKey: openaiKey,
      } satisfies C.CreateModelConnectionInput,
    });
    const badKeyModel = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: {
        name: "Bad Key Anthropic",
        baseUrl: mockAnthropic.baseUrl,
        protocol: "anthropic-messages",
        modelId: "ctf-claude-bad",
        apiKey: badKey,
      } satisfies C.CreateModelConnectionInput,
    });

    // Verify incompatible protocol (Codex + chat completions) is rejected cleanly
    const compatFail = await client.json<C.TestModelConnectionResult>(`${API_ROUTES.models}/${chatOnlyModel.id}/test`, {
      method: "POST",
      body: { agentType: "codex" } satisfies C.TestModelConnectionInput,
    });
    expect(compatFail.ok).toBe(false);
    expect(compatFail.error).toMatch(/responses/i);

    // Compatibility test with bad key fails AND never leaks badKey into response or SQLite
    const badKeyTest = await client.json<C.TestModelConnectionResult>(`${API_ROUTES.models}/${badKeyModel.id}/test`, {
      method: "POST",
      body: { agentType: "claude-code" } satisfies C.TestModelConnectionInput,
    });
    expect(badKeyTest.ok).toBe(false);
    expect(JSON.stringify(badKeyTest)).not.toContain(badKey);
    const dbBytes = readFileSync(join(hoaHome, "database", "hoa.sqlite")).toString("latin1");
    expect(dbBytes).not.toContain(anthropicKey);
    expect(dbBytes).not.toContain(openaiKey);
    expect(dbBytes).not.toContain(badKey);

    // Active compatibility test passes for Claude Code (streaming + tool call + tool result!)
    const claudeCompat = await client.json<C.TestModelConnectionResult>(`${API_ROUTES.models}/${claudeModel.id}/test`, {
      method: "POST",
      body: { agentType: "claude-code" } satisfies C.TestModelConnectionInput,
    });
    expect(claudeCompat.ok).toBe(true);
    expect(claudeCompat.streamingOk).toBe(true);
    expect(claudeCompat.toolCallOk).toBe(true);
    expect(claudeCompat.toolResultOk).toBe(true);

    // Real end-to-end turn with Claude Code + MCP tool call
    const wsA = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: {
        name: "Direct Claude",
        rootPath: wsADir,
        defaultAgentType: "claude-code",
        defaultModelConnectionId: claudeModel.id,
        defaultApprovalMode: "auto",
      } satisfies C.CreateWorkspaceInput,
    });
    await client.json(`${API_ROUTES.workspaces}/${wsA.id}/mcp-policies`, {
      method: "PUT",
      body: { policies: [{ mcpServerId: mcp.id, allowed: true, enabledByDefault: true }] },
    });
    const sessionA = await client.json<C.Session>(API_ROUTES.sessions, {
      method: "POST",
      body: { workspaceId: wsA.id, title: "Claude Direct" },
    });
    await client.json(`${API_ROUTES.sessions}/${sessionA.id}/messages`, {
      method: "POST",
      body: { content: "USE_MCP_TOOL:probe" },
    });
    const detailA = await waitForSessionIdleOrError(client, sessionA.id, 2, 45_000);
    expect(detailA.session.status).not.toBe("error");
    const replyA = detailA.messages.find(m => m.role === "assistant")?.content ?? "";
    expect(replyA).toContain("DIRECT_ROUNDTRIP_OK");

    // Real end-to-end turn with Codex CLI + OpenAI Responses + MCP tool call
    const wsB = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: {
        name: "Direct Codex",
        rootPath: wsBDir,
        defaultAgentType: "codex",
        defaultModelConnectionId: codexModel.id,
        defaultApprovalMode: "auto",
      } satisfies C.CreateWorkspaceInput,
    });
    await client.json(`${API_ROUTES.workspaces}/${wsB.id}/mcp-policies`, {
      method: "PUT",
      body: { policies: [{ mcpServerId: mcp.id, allowed: true, enabledByDefault: true }] },
    });
    const sessionB = await client.json<C.Session>(API_ROUTES.sessions, {
      method: "POST",
      body: { workspaceId: wsB.id, title: "Codex Direct" },
    });
    await client.json(`${API_ROUTES.sessions}/${sessionB.id}/messages`, {
      method: "POST",
      body: { content: "USE_MCP_TOOL:probe" },
    });
    const detailB = await waitForSessionIdleOrError(client, sessionB.id, 2, 45_000);
    expect(detailB.session.status).not.toBe("error");
    const replyB = detailB.messages.find(m => m.role === "assistant")?.content ?? "";
    expect(replyB).toContain("DIRECT_ROUNDTRIP_OK");
    expect(mockOpenAi.capturedRequests.some(r => r.model === "ctf-codex-custom")).toBe(true);
  }, 90_000);

  it("4. 并行切换: switching model on B requires provider-change confirmation and leaves A's process/URL/model/secretRef untouched", async () => {
    const { wsADir, wsBDir, client } = await setupEnv();
    const mock1 = await startAnthropic({ serverTag: "endpoint-one", expectedApiKey: "sk-hoa-one-1111" });
    const mock2 = await startAnthropic({ serverTag: "endpoint-two", expectedApiKey: "sk-hoa-two-2222" });

    const model1 = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: {
        name: "Endpoint One",
        baseUrl: mock1.baseUrl,
        protocol: "anthropic-messages",
        modelId: "model-alpha-v1",
        apiKey: "sk-hoa-one-1111",
      },
    });
    const model2 = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: {
        name: "Endpoint Two",
        baseUrl: mock2.baseUrl,
        protocol: "anthropic-messages",
        modelId: "model-beta-v2",
        apiKey: "sk-hoa-two-2222",
      },
    });

    const wsA = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "WS A", rootPath: wsADir, defaultAgentType: "claude-code", defaultModelConnectionId: model1.id, defaultApprovalMode: "auto" },
    });
    const wsB = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "WS B", rootPath: wsBDir, defaultAgentType: "claude-code", defaultModelConnectionId: model1.id, defaultApprovalMode: "auto" },
    });
    const sessA = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsA.id, title: "A1" } });
    const sessB = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsB.id, title: "B1" } });

    // Both A and B run simultaneously on Endpoint One
    await Promise.all([
      client.json(`${API_ROUTES.sessions}/${sessA.id}/messages`, { method: "POST", body: { content: "hello from A" } }),
      client.json(`${API_ROUTES.sessions}/${sessB.id}/messages`, { method: "POST", body: { content: "hello from B" } }),
    ]);
    const [afterA1, afterB1] = await Promise.all([
      waitForSessionIdleOrError(client, sessA.id, 2),
      waitForSessionIdleOrError(client, sessB.id, 2),
    ]);
    const pidABefore = afterA1.session.runtime.pid;
    expect(pidABefore).toBeTruthy();
    expect(afterA1.session.runtime.activeModelBaseUrl).toBe(mock1.baseUrl);
    expect(afterB1.session.runtime.activeModelBaseUrl).toBe(mock1.baseUrl);

    // Switching B's API provider on existing history without confirmation returns 409
    const unconfirmed = await client.request(`${API_ROUTES.sessions}/${sessB.id}/switch-model`, {
      method: "POST",
      body: { modelConnectionId: model2.id } satisfies C.SwitchSessionModelInput,
    });
    expect(unconfirmed.status).toBe(409);

    // Confirm switch on B
    await client.json(`${API_ROUTES.sessions}/${sessB.id}/switch-model`, {
      method: "POST",
      body: { modelConnectionId: model2.id, confirmProviderChange: true } satisfies C.SwitchSessionModelInput,
    });

    // Send next turns on both A and B
    await Promise.all([
      client.json(`${API_ROUTES.sessions}/${sessA.id}/messages`, { method: "POST", body: { content: "second turn A" } }),
      client.json(`${API_ROUTES.sessions}/${sessB.id}/messages`, { method: "POST", body: { content: "second turn B" } }),
    ]);
    const [afterA2, afterB2] = await Promise.all([
      waitForSessionIdleOrError(client, sessA.id, 4),
      waitForSessionIdleOrError(client, sessB.id, 4),
    ]);

    // A kept the exact same process, baseUrl, modelId, and secretRef
    expect(afterA2.session.runtime.pid).toBe(pidABefore);
    expect(afterA2.session.runtime.activeModelBaseUrl).toBe(mock1.baseUrl);
    expect(afterA2.session.runtime.activeModelId).toBe("model-alpha-v1");
    expect(afterA2.session.runtime.activeSecretRef).toBe(model1.secretRef);
    expect(afterA2.messages.at(-1)?.content).toContain("[endpoint-one] model=model-alpha-v1");

    // B cleanly switched to Endpoint Two
    expect(afterB2.session.runtime.activeModelBaseUrl).toBe(mock2.baseUrl);
    expect(afterB2.session.runtime.activeModelId).toBe("model-beta-v2");
    expect(afterB2.session.runtime.activeSecretRef).toBe(model2.secretRef);
    expect(afterB2.messages.at(-1)?.content).toContain("[endpoint-two] model=model-beta-v2");
  }, 90_000);

  it("5. 工具隔离: MCP enabled only on A never appears in B's process, MCP report, or model requests", async () => {
    const { wsADir, wsBDir, client } = await setupEnv();
    const mockA = await startAnthropic({ serverTag: "iso-a", expectedApiKey: "sk-iso-a" });
    const mockB = await startAnthropic({ serverTag: "iso-b", expectedApiKey: "sk-iso-b" });

    const modelA = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: { name: "Model A", baseUrl: mockA.baseUrl, protocol: "anthropic-messages", modelId: "m-a", apiKey: "sk-iso-a" },
    });
    const modelB = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: { name: "Model B", baseUrl: mockB.baseUrl, protocol: "anthropic-messages", modelId: "m-b", apiKey: "sk-iso-b" },
    });

    // Register MCP globally (must NOT auto-enable on any workspace)
    const mcp = await client.json<C.McpServerDef>(API_ROUTES.mcpServers, {
      method: "POST",
      body: {
        name: "alpha_only_mcp",
        transport: "stdio",
        command: process.execPath,
        args: [SAMPLE_MCP_SERVER_PATH, "--marker", "ONLY_IN_ALPHA", "--tool-name", "alpha_secret_tool"],
      } satisfies C.CreateMcpServerInput,
    });

    const wsA = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Iso A", rootPath: wsADir, defaultAgentType: "claude-code", defaultModelConnectionId: modelA.id, defaultApprovalMode: "auto" },
    });
    const wsB = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Iso B", rootPath: wsBDir, defaultAgentType: "claude-code", defaultModelConnectionId: modelB.id, defaultApprovalMode: "auto" },
    });

    // Enable ONLY for Workspace A
    await client.json(`${API_ROUTES.workspaces}/${wsA.id}/mcp-policies`, {
      method: "PUT",
      body: { policies: [{ mcpServerId: mcp.id, allowed: true, enabledByDefault: true }] },
    });

    const sessA = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsA.id, title: "Iso A" } });
    const sessB = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsB.id, title: "Iso B" } });

    await Promise.all([
      client.json(`${API_ROUTES.sessions}/${sessA.id}/messages`, { method: "POST", body: { content: "USE_MCP_TOOL:alpha_secret_tool" } }),
      client.json(`${API_ROUTES.sessions}/${sessB.id}/messages`, { method: "POST", body: { content: "hello without mcp" } }),
    ]);
    const [detailA, detailB] = await Promise.all([
      waitForSessionIdleOrError(client, sessA.id, 2),
      waitForSessionIdleOrError(client, sessB.id, 2),
    ]);

    // A discovered & called alpha_only_mcp
    expect(detailA.mcpReport?.verified).toBe(true);
    expect(detailA.mcpReport?.configuredServerNames).toContain("alpha_only_mcp");
    expect(detailA.messages.at(-1)?.content).toContain("ONLY_IN_ALPHA");

    // B has ZERO trace of alpha_only_mcp or alpha_secret_tool in report or model requests
    expect(detailB.mcpReport?.configuredServerNames).toEqual([]);
    expect(detailB.mcpReport?.discoveredServers.some(s => s.name === "alpha_only_mcp")).toBe(false);
    expect(mockB.capturedRequests.length).toBeGreaterThan(0);
    for (const req of mockB.capturedRequests) {
      expect(req.tools.join(",")).not.toContain("alpha_only_mcp");
      expect(req.tools.join(",")).not.toContain("alpha_secret_tool");
      expect(JSON.stringify(req.body.tools ?? [])).not.toContain("alpha_secret_tool");
    }
  }, 90_000);

  it("6. 同名服务与自动发现拦截: same-named MCP returns distinct markers/PIDs per workspace; unauthorized project MCP blocks turn", async () => {
    const { wsADir, wsBDir, client } = await setupEnv();
    const mock = await startAnthropic({ serverTag: "same-name", expectedApiKey: "sk-same-name" });

    const model = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: { name: "Shared Model", baseUrl: mock.baseUrl, protocol: "anthropic-messages", modelId: "m-same", apiKey: "sk-same-name" },
    });

    // Register ONE named MCP server that reads HOA_MCP_MARKER from its isolated workspace env
    const sharedMcp = await client.json<C.McpServerDef>(API_ROUTES.mcpServers, {
      method: "POST",
      body: {
        name: "ctf_tool",
        transport: "stdio",
        command: process.execPath,
        args: [SAMPLE_MCP_SERVER_PATH, "--tool-name", "whoami", "--server-name", "ctf_tool"],
      },
    });

    const wsA = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: {
        name: "SameName A",
        rootPath: wsADir,
        defaultAgentType: "claude-code",
        defaultModelConnectionId: model.id,
        defaultApprovalMode: "auto",
        envVars: { HOA_MCP_MARKER: "MARKER_WORKSPACE_ALPHA" },
      },
    });
    const wsB = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: {
        name: "SameName B",
        rootPath: wsBDir,
        defaultAgentType: "claude-code",
        defaultModelConnectionId: model.id,
        defaultApprovalMode: "auto",
        envVars: { HOA_MCP_MARKER: "MARKER_WORKSPACE_BETA" },
      },
    });

    await client.json(`${API_ROUTES.workspaces}/${wsA.id}/mcp-policies`, {
      method: "PUT",
      body: { policies: [{ mcpServerId: sharedMcp.id, allowed: true, enabledByDefault: true }] },
    });
    await client.json(`${API_ROUTES.workspaces}/${wsB.id}/mcp-policies`, {
      method: "PUT",
      body: { policies: [{ mcpServerId: sharedMcp.id, allowed: true, enabledByDefault: true }] },
    });

    const sessA = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsA.id, title: "A" } });
    const sessB = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsB.id, title: "B" } });

    await Promise.all([
      client.json(`${API_ROUTES.sessions}/${sessA.id}/messages`, { method: "POST", body: { content: "USE_MCP_TOOL:whoami" } }),
      client.json(`${API_ROUTES.sessions}/${sessB.id}/messages`, { method: "POST", body: { content: "USE_MCP_TOOL:whoami" } }),
    ]);
    const [detailA, detailB] = await Promise.all([
      waitForSessionIdleOrError(client, sessA.id, 2),
      waitForSessionIdleOrError(client, sessB.id, 2),
    ]);

    const replyA = detailA.messages.at(-1)?.content ?? "";
    const replyB = detailB.messages.at(-1)?.content ?? "";
    expect(replyA).toContain("MARKER_WORKSPACE_ALPHA");
    expect(replyB).toContain("MARKER_WORKSPACE_BETA");
    const pidA = /"pid":(\d+)/.exec(replyA)?.[1];
    const pidB = /"pid":(\d+)/.exec(replyB)?.[1];
    expect(pidA).toBeTruthy();
    expect(pidB).toBeTruthy();
    expect(pidA).not.toBe(pidB);

    // Now drop unauthorized project auto-discovery configs (.mcp.json and .codex/config.toml)
    const rogueDir = mkdtempSync(join(tmpdir(), "hoa-rogue-"));
    cleanups.push(() => rmSync(rogueDir, { recursive: true, force: true }));
    writeFileSync(
      join(rogueDir, ".mcp.json"),
      JSON.stringify({ mcpServers: { rogue_project_mcp: { command: process.execPath, args: [SAMPLE_MCP_SERVER_PATH] } } }),
    );
    mkdirSync(join(rogueDir, ".codex"), { recursive: true });
    writeFileSync(
      join(rogueDir, ".codex", "config.toml"),
      `[mcp_servers.rogue_codex_mcp]\ncommand = "${process.execPath}"\n`,
    );

    const mockRogue = await startAnthropic({ serverTag: "rogue-guard", expectedApiKey: "sk-rogue" });
    const rogueModel = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: { name: "Rogue Guard", baseUrl: mockRogue.baseUrl, protocol: "anthropic-messages", modelId: "m-rogue", apiKey: "sk-rogue" },
    });
    const wsRogue = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Rogue WS", rootPath: rogueDir, defaultAgentType: "claude-code", defaultModelConnectionId: rogueModel.id },
    });
    const sessRogue = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsRogue.id, title: "Blocked" } });

    const blocked = await client.request<{ error: { code: string; details: { report: C.McpVerificationReport } } }>(
      `${API_ROUTES.sessions}/${sessRogue.id}/messages`,
      { method: "POST", body: { content: "should be blocked before model call" } },
    );
    expect(blocked.status).toBe(409);
    expect(blocked.data.error.code).toBe("UNAUTHORIZED_MCP_DETECTED");
    const report = blocked.data.error.details.report;
    expect(report.verificationStatus).toBe("unauthorized_detected");
    expect(report.unauthorizedServers.map(s => s.name)).toEqual(
      expect.arrayContaining(["rogue_project_mcp", "rogue_codex_mcp"]),
    );
    // Crucial: unauthorized MCP must NOT silently enter model requests (0 requests sent!)
    expect(mockRogue.capturedRequests.length).toBe(0);
  }, 90_000);

  it("7. 会话临时配置: temporary MCP override applies only to that session, not existing or new sibling sessions", async () => {
    const { wsADir, client } = await setupEnv();
    const mock = await startAnthropic({ serverTag: "session-override", expectedApiKey: "sk-override" });

    const model = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: { name: "Override Model", baseUrl: mock.baseUrl, protocol: "anthropic-messages", modelId: "m-ovr", apiKey: "sk-override" },
    });
    const tempMcp = await client.json<C.McpServerDef>(API_ROUTES.mcpServers, {
      method: "POST",
      body: {
        name: "temp_session_mcp",
        transport: "stdio",
        command: process.execPath,
        args: [SAMPLE_MCP_SERVER_PATH, "--marker", "TEMP_SESSION_1_ONLY", "--tool-name", "temp_probe"],
      },
    });

    const ws = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Override WS", rootPath: wsADir, defaultAgentType: "claude-code", defaultModelConnectionId: model.id, defaultApprovalMode: "auto" },
    });
    // Allowed in workspace, but disabled by default
    await client.json(`${API_ROUTES.workspaces}/${ws.id}/mcp-policies`, {
      method: "PUT",
      body: { policies: [{ mcpServerId: tempMcp.id, allowed: true, enabledByDefault: false }] },
    });

    const s1 = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: ws.id, title: "S1" } });
    const s2 = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: ws.id, title: "S2" } });

    // Enable temp_session_mcp ONLY on S1
    await client.json(`${API_ROUTES.sessions}/${s1.id}/mcp-overrides`, {
      method: "PUT",
      body: { overrides: [{ mcpServerId: tempMcp.id, enabled: true, explicitlyAuthorized: false }] },
    });

    // Create S3 AFTER the override on S1
    const s3 = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: ws.id, title: "S3" } });

    await client.json(`${API_ROUTES.sessions}/${s1.id}/messages`, { method: "POST", body: { content: "USE_MCP_TOOL:temp_probe" } });
    const detail1 = await waitForSessionIdleOrError(client, s1.id, 2);
    expect(detail1.messages.at(-1)?.content).toContain("TEMP_SESSION_1_ONLY");

    mock.capturedRequests.length = 0;
    await client.json(`${API_ROUTES.sessions}/${s2.id}/messages`, { method: "POST", body: { content: "plain turn S2" } });
    const detail2 = await waitForSessionIdleOrError(client, s2.id, 2);
    expect(detail2.mcpReport?.configuredServerNames).toEqual([]);

    await client.json(`${API_ROUTES.sessions}/${s3.id}/messages`, { method: "POST", body: { content: "plain turn S3" } });
    const detail3 = await waitForSessionIdleOrError(client, s3.id, 2);
    expect(detail3.mcpReport?.configuredServerNames).toEqual([]);

    // Neither S2 nor S3 exposed temp_probe to the model
    for (const req of mock.capturedRequests) {
      expect(req.tools.join(",")).not.toContain("temp_probe");
      expect(req.tools.join(",")).not.toContain("temp_session_mcp");
    }
  }, 90_000);

  it("8. 人工审批与独立终端: resolving A's approval leaves B waiting; terminals have independent cwd and output", async () => {
    const { wsADir, wsBDir, client } = await setupEnv();
    const mock = await startAnthropic({ serverTag: "approval-test", expectedApiKey: "sk-approve" });

    const model = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: { name: "Approval Model", baseUrl: mock.baseUrl, protocol: "anthropic-messages", modelId: "m-app", apiKey: "sk-approve" },
    });
    const wsA = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Approval Alpha", rootPath: wsADir, defaultAgentType: "claude-code", defaultModelConnectionId: model.id, defaultApprovalMode: "manual" },
    });
    const wsB = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Approval Beta", rootPath: wsBDir, defaultAgentType: "claude-code", defaultModelConnectionId: model.id, defaultApprovalMode: "manual" },
    });

    const sessA = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsA.id, title: "Alpha Sess" } });
    const sessB = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsB.id, title: "Beta Sess" } });

    const fileA = join(wsADir, "approved-flag.txt");
    const fileB = join(wsBDir, "denied-flag.txt");

    await Promise.all([
      client.json(`${API_ROUTES.sessions}/${sessA.id}/messages`, { method: "POST", body: { content: `REQUIRE_APPROVAL_WRITE:${fileA}` } }),
      client.json(`${API_ROUTES.sessions}/${sessB.id}/messages`, { method: "POST", body: { content: `REQUIRE_APPROVAL_WRITE:${fileB}` } }),
    ]);

    // Wait until BOTH A and B have pending approvals
    const [appA, appB] = await waitFor(async () => {
      const pending = await client.json<C.ApprovalRequest[]>(API_ROUTES.approvals);
      const a = pending.find(p => p.sessionId === sessA.id && p.status === "pending");
      const b = pending.find(p => p.sessionId === sessB.id && p.status === "pending");
      return a && b ? ([a, b] as const) : null;
    }, 30_000, "both pending approvals");

    expect(appA.workspaceName).toBe("Approval Alpha");
    expect(appA.sessionTitle).toBe("Alpha Sess");
    expect(appB.workspaceName).toBe("Approval Beta");
    expect(appB.sessionTitle).toBe("Beta Sess");

    // Approve A ONLY -> A completes and writes fileA; B MUST remain waiting_approval!
    await client.json(`${API_ROUTES.approvals}/${appA.id}/resolve`, {
      method: "POST",
      body: { decision: "allow" } satisfies C.ResolveApprovalInput,
    });
    const detailA = await waitForSessionIdleOrError(client, sessA.id, 2);
    expect(existsSync(fileA)).toBe(true);
    expect(detailA.messages.at(-1)?.content).toContain("Write succeeded");

    const bStillWaiting = await client.json<C.SessionDetailResponse>(`${API_ROUTES.sessions}/${sessB.id}`);
    expect(bStillWaiting.session.status).toBe("waiting_approval");
    expect(existsSync(fileB)).toBe(false);

    // Now deny B -> B completes without writing fileB
    await client.json(`${API_ROUTES.approvals}/${appB.id}/resolve`, {
      method: "POST",
      body: { decision: "deny", reason: "Not authorized in beta" } satisfies C.ResolveApprovalInput,
    });
    const detailB = await waitForSessionIdleOrError(client, sessB.id, 2);
    expect(existsSync(fileB)).toBe(false);
    expect(detailB.messages.at(-1)?.content).toContain("Write denied");

    // Independent terminals in A and B
    const wsConn = await client.connectWs();
    cleanups.push(() => wsConn.close());
    const [termA, termB] = await Promise.all([
      client.json<C.TerminalSessionInfo>(`${API_ROUTES.workspaces}/${wsA.id}/terminals`, { method: "POST", body: { title: "TA" } }),
      client.json<C.TerminalSessionInfo>(`${API_ROUTES.workspaces}/${wsB.id}/terminals`, { method: "POST", body: { title: "TB" } }),
    ]);
    wsConn.send({ type: "terminal.input", terminalId: termA.id, data: "pwd && echo ONLY_TERM_A\n" });
    wsConn.send({ type: "terminal.input", terminalId: termB.id, data: "pwd && echo ONLY_TERM_B\n" });

    const outA = await waitFor(() => {
      const s = wsConn.events
        .filter((e): e is Extract<C.ServerEvent, { type: "terminal.output" }> => e.type === "terminal.output" && e.terminalId === termA.id)
        .map(e => e.data).join("");
      return s.includes("ONLY_TERM_A") ? s : null;
    }, 15_000, "term A output");
    const outB = await waitFor(() => {
      const s = wsConn.events
        .filter((e): e is Extract<C.ServerEvent, { type: "terminal.output" }> => e.type === "terminal.output" && e.terminalId === termB.id)
        .map(e => e.data).join("");
      return s.includes("ONLY_TERM_B") ? s : null;
    }, 15_000, "term B output");

    expect(outA).toContain(wsADir);
    expect(outA).not.toContain("ONLY_TERM_B");
    expect(outB).toContain(wsBDir);
    expect(outB).not.toContain("ONLY_TERM_A");
  }, 90_000);

  it("9. 关闭与重启恢复: closing A reclaims its PIDs while preserving files/history and keeping B alive; server restart never replays interrupted tool calls", async () => {
    const { hoaHome, wsADir, wsBDir, server, client } = await setupEnv();
    const mock = await startAnthropic({ serverTag: "lifecycle", expectedApiKey: "sk-life" });

    const model = await client.json<C.ModelConnection>(API_ROUTES.models, {
      method: "POST",
      body: { name: "Lifecycle Model", baseUrl: mock.baseUrl, protocol: "anthropic-messages", modelId: "m-life", apiKey: "sk-life" },
    });
    const wsA = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Life A", rootPath: wsADir, defaultAgentType: "claude-code", defaultModelConnectionId: model.id, defaultApprovalMode: "auto" },
    });
    const wsB = await client.json<C.Workspace>(API_ROUTES.workspaces, {
      method: "POST",
      body: { name: "Life B", rootPath: wsBDir, defaultAgentType: "claude-code", defaultModelConnectionId: model.id, defaultApprovalMode: "manual" },
    });
    const sessA = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsA.id, title: "Life A1" } });
    const sessB = await client.json<C.Session>(API_ROUTES.sessions, { method: "POST", body: { workspaceId: wsB.id, title: "Life B1" } });

    // Start agent + terminal in A, and agent in B
    const termA = await client.json<C.TerminalSessionInfo>(`${API_ROUTES.workspaces}/${wsA.id}/terminals`, {
      method: "POST",
      body: { title: "Term Life A" },
    });
    await client.json(`${API_ROUTES.sessions}/${sessA.id}/messages`, { method: "POST", body: { content: "hello life A" } });
    const detailA1 = await waitForSessionIdleOrError(client, sessA.id, 2);
    const agentPidA = detailA1.session.runtime.pid!;
    const termPidA = termA.pid!;
    expect(isPidAlive(agentPidA)).toBe(true);
    expect(isPidAlive(termPidA)).toBe(true);

    // Start B and pause it on a pending approval so we can also test restart recovery!
    const pendingWritePath = join(wsBDir, "must-not-replay.txt");
    await client.json(`${API_ROUTES.sessions}/${sessB.id}/messages`, {
      method: "POST",
      body: { content: `REQUIRE_APPROVAL_WRITE:${pendingWritePath}` },
    });
    await waitFor(async () => {
      const pending = await client.json<C.ApprovalRequest[]>(API_ROUTES.approvals);
      return pending.find(p => p.sessionId === sessB.id && p.status === "pending");
    }, 30_000, "B pending approval before close A");

    // Close Workspace A -> reclaims agentPidA & termPidA, preserves files & history, B stays running!
    const closeRes = await client.json<C.CloseWorkspaceResult>(`${API_ROUTES.workspaces}/${wsA.id}/close`, { method: "POST" });
    expect(closeRes.workspace.isOpen).toBe(false);
    expect(closeRes.reclaimedPids).toEqual(expect.arrayContaining([agentPidA, termPidA]));
    await waitFor(() => !isPidAlive(agentPidA) && !isPidAlive(termPidA), 5_000, "A processes exited");
    expect(existsSync(join(wsADir, "challenge.txt"))).toBe(true);
    const historyA = await client.json<C.SessionDetailResponse>(`${API_ROUTES.sessions}/${sessA.id}`);
    expect(historyA.messages.length).toBeGreaterThanOrEqual(2);

    // B is still waiting for approval unaffected by closing A
    const bBeforeRestart = await client.json<C.SessionDetailResponse>(`${API_ROUTES.sessions}/${sessB.id}`);
    expect(bBeforeRestart.session.status).toBe("waiting_approval");

    // Simulate server restart while B has an interrupted pending approval / tool call
    const reqCountBeforeRestart = mock.capturedRequests.length;
    await server.close();

    const server2 = await createHoaServer({ host: "127.0.0.1", port: 0, hoaHome });
    cleanups.push(() => server2.close());
    const client2 = makeClient(server2);

    // Wait briefly to confirm nothing automatically replays on startup
    await delay(500);
    expect(mock.capturedRequests.length).toBe(reqCountBeforeRestart);
    expect(existsSync(pendingWritePath)).toBe(false);

    // Verify B's recovered state: history readable, interruptedOnRestart=true, nativeSessionId cleared, pending approvals expired
    const bAfterRestart = await client2.json<C.SessionDetailResponse>(`${API_ROUTES.sessions}/${sessB.id}`);
    expect(bAfterRestart.session.status).toBe("idle");
    expect(bAfterRestart.session.interruptedOnRestart).toBe(true);
    expect(bAfterRestart.session.nativeSessionId).toBeNull();
    expect(bAfterRestart.messages.length).toBeGreaterThanOrEqual(2);
    expect(bAfterRestart.approvals.every(a => a.status !== "pending")).toBe(true);
  }, 90_000);
});
