import type { DiscoveredMcpServer, ReasoningEffort, ResolveApprovalInput, ToolCallRecord } from "@hoa/contracts";
import { join } from "node:path";
import {
  AgentProcess, array, mcpStatus, message, number, object, requestId, string, toolOutput, validateMcpServers,
  type WireObject,
} from "./agentProcess.js";
import { writePrivateFile } from "./secrets.js";
import { syncMountedSkills, type MountedSkillSource } from "./skillMount.js";
import { buildSafeChildEnv, type AgentLaunchConfig, type AgentTransport, type NativeRequestId } from "./types.js";

const approvalMethods = {
  "item/commandExecution/requestApproval": ["command", "Command execution"],
  "item/fileChange/requestApproval": ["file_change", "File changes"],
  "item/permissions/requestApproval": ["permissions", "Additional permissions"],
  "mcpServer/elicitation/request": ["tool", "MCP elicitation"],
} as const;

type ApprovalMethod = keyof typeof approvalMethods;

function toml(value: string): string {
  return JSON.stringify(value).replaceAll("\x7f", "\\u007f");
}

function tomlArray(values: readonly string[]): string {
  return `[${values.map(toml).join(", ")}]`;
}

function codexConfiguration(config: AgentLaunchConfig, env: Record<string, string>): string {
  const { modelId, name, baseUrl } = config.modelConnection;
  const servers = config.mcpServers ?? [];
  validateMcpServers(servers);
  const inherited = new Map<string, string>();
  const lines = [
    `model = ${toml(modelId)}`,
    'model_provider = "house"',
    "check_for_update_on_startup = false",
    "",
    "[model_providers.house]",
    `name = ${toml(name)}`,
    `base_url = ${toml(baseUrl)}`,
    'env_key = "HOA_MODEL_API_KEY"',
    'wire_api = "responses"',
    "",
    `[projects.${toml(config.workspaceRoot)}]`,
    'trust_level = "untrusted"',
  ];

  function passSecret(key: string, value: string) {
    if (key === "HOA_MODEL_API_KEY" || (key in env && inherited.get(key) !== value)) {
      throw new Error(`Conflicting MCP environment variable "${key}"`);
    }
    inherited.set(key, value);
    env[key] = value;
  }

  const reservedSecretKeys = new Set<string>([
    ...Object.keys(env),
    ...servers.flatMap(s => Object.keys(s.secretEnv ?? {})),
  ]);
  let bearerAliasCounter = 0;
  function allocateBearerKey(): string {
    let candidate = `HOA_MCP_BEARER_${bearerAliasCounter++}`;
    while (reservedSecretKeys.has(candidate) || candidate in env) {
      candidate = `HOA_MCP_BEARER_${bearerAliasCounter++}`;
    }
    reservedSecretKeys.add(candidate);
    return candidate;
  }

  for (let index = 0; index < servers.length; index += 1) {
    const server = servers[index]!;
    if (server.transport === "sse") {
      throw new Error(
        `MCP server "${server.name}" uses legacy SSE transport, which Codex CLI does not support natively; use Claude Code or a Streamable HTTP / stdio endpoint.`,
      );
    }
    lines.push("", `[mcp_servers.${toml(server.name)}]`);
    if (server.transport === "stdio") {
      const secretVars = Object.keys(server.secretEnv ?? {});
      lines.push(`command = ${toml(server.command!)}`, `args = ${tomlArray(server.args ?? [])}`);
      const vars = Object.entries(server.env ?? {}).filter(([key]) => !secretVars.includes(key));
      if (vars.length) {
        lines.push(`env = { ${vars.map(([key, value]) => `${toml(key)} = ${toml(value)}`).join(", ")} }`);
      }
      for (const [key, value] of Object.entries(server.secretEnv ?? {})) passSecret(key, value);
      if (secretVars.length) lines.push(`env_vars = ${tomlArray(secretVars)}`);
    } else {
      lines.push(`url = ${toml(server.url!)}`);
      const secretVars = Object.keys(server.secretEnv ?? {});
      const token = server.bearerTokenEnvVar
        ?? (server.secretEnv?.MCP_BEARER_TOKEN !== undefined || server.env?.MCP_BEARER_TOKEN !== undefined
          ? "MCP_BEARER_TOKEN"
          : secretVars.length === 1
            ? secretVars[0]
            : undefined);
      if (token) {
        if (token === "HOA_MODEL_API_KEY") throw new Error("MCP cannot reference the model credential");
        const value = server.secretEnv?.[token] ?? server.env?.[token];
        if (value === undefined) throw new Error(`Missing bearer token for MCP server "${server.name}"`);
        const exportedKey = token === "MCP_BEARER_TOKEN" ? allocateBearerKey() : token;
        passSecret(exportedKey, value);
        lines.push(`bearer_token_env_var = ${toml(exportedKey)}`);
      }
    }
  }
  lines.push("", "[shell_environment_policy]",
    `exclude = ${tomlArray(["HOA_MODEL_API_KEY", ...inherited.keys()])}`);
  return lines.join("\n") + "\n";
}

export class CodexTransport extends AgentProcess implements AgentTransport {
  #requestCounter = 0;
  #turn: { id?: string } | undefined;
  readonly #approvals = new Map<NativeRequestId, { method: ApprovalMethod; params: WireObject }>();
  readonly #mcp = new Map<string, DiscoveredMcpServer>();
  readonly #streamedText = new Map<string, string>();
  readonly #toolStarts = new Map<string, string>();

  async start(config: AgentLaunchConfig): Promise<void> {
    await this.startAgent(config, "codexHome", async () => {
      const env = buildSafeChildEnv(config.envVars, this.knownSecrets);
      env.CODEX_HOME = this.isolatedConfigDir!;
      env.HOA_MODEL_API_KEY = config.apiKey;
      const contents = codexConfiguration(this.config, env);
      writePrivateFile(join(env.CODEX_HOME, "config.toml"), contents);
      syncMountedSkills(env.CODEX_HOME, config.mountedSkills ?? []);
      this.launch(config.binaryPath ?? "codex", [
        "app-server", "--stdio", "--strict-config", "-c", "thread_unload_delay_secs=0",
      ], env);
      await this.#rpc("initialize", {
        clientInfo: { name: "house-of-agents", title: "The House of Agents", version: "0.1.0" },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      await this.write({ method: "initialized" });

      const layers = await this.activeProjectLayers();
      if (layers.length) {
        this.emit({ type: "mcp_report", report: this.makeReport(null, this.scanProject(), layers) });
        throw new Error("Codex loaded an active project configuration layer");
      }

      const options = {
        cwd: this.config.workspaceRoot,
        approvalPolicy: config.approvalMode === "auto" ? "never" : "on-request",
        approvalsReviewer: "user",
        sandbox: config.approvalMode === "manual"
          ? "read-only"
          : config.approvalMode === "auto"
            ? "danger-full-access"
            : "workspace-write",
        model: config.modelConnection.modelId,
        modelProvider: "house",
        ...(config.systemPrompt?.trim() ? { developerInstructions: config.systemPrompt } : {}),
      };
      const response = config.nativeSessionId
        ? await this.#rpc("thread/resume", { ...options, threadId: config.nativeSessionId })
        : await this.#rpc("thread/start", options);
      const id = string(object(response.thread).id);
      if (!id) throw new Error("Codex did not return a thread ID");
      this.reportSession(id);
      await this.verifyMcp();
    });
  }

  async #rpc(method: string, params: WireObject): Promise<WireObject> {
    const id = this.#requestCounter++;
    return object(await this.request(id, { id, method, params }, method));
  }

  protected override async activeProjectLayers(): Promise<string[]> {
    const result = await this.#rpc("config/read", { cwd: this.config.workspaceRoot, includeLayers: true });
    if (!Array.isArray(result.layers)) throw new Error("Codex did not return configuration layers");
    return result.layers.map(object)
      .filter(layer => (object(layer.name).type ?? layer.name) === "project" && layer.disabledReason == null)
      .map(layer => string(object(layer.name).dotCodexFolder) ?? "Codex project configuration");
  }

  async getMcpStatus(): Promise<DiscoveredMcpServer[]> {
    const threadId = this.nativeSessionId;
    if (!threadId) throw new Error("Codex thread is unavailable");
    const inventory = new Map<string, DiscoveredMcpServer>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.#rpc("mcpServerStatus/list", {
        threadId, detail: "full", limit: 100, ...(cursor === undefined ? {} : { cursor }),
      });
      if (!Array.isArray(page.data)) throw new Error("Codex did not return an MCP inventory");
      for (const entry of page.data.map(object)) {
        const name = string(entry.name);
        if (!name || !entry.tools || typeof entry.tools !== "object" || Array.isArray(entry.tools)) {
          throw new Error("Codex returned an invalid MCP status");
        }
        const tools = Object.keys(object(entry.tools));
        const error = string(entry.toolsError) ?? string(entry.error) ?? this.#mcp.get(name)?.error;
        const status = mcpStatus(entry.runtimeStatus ?? entry.status ?? this.#mcp.get(name)?.status ??
          (tools.length ? "connected" : error ? "failed" : "unknown"));
        inventory.set(name, {
          name, tools, status,
          source: this.#source(name, entry),
          ...(error ? { error: this.redact(error) } : {}),
        });
      }
      cursor = string(page.nextCursor);
      if (cursor !== undefined) {
        if (cursors.has(cursor)) throw new Error("Codex returned a repeated MCP page cursor");
        cursors.add(cursor);
      }
    } while (cursor !== undefined);
    for (const [name, entry] of this.#mcp) {
      if (!inventory.has(name)) inventory.set(name, entry);
    }
    return [...inventory.values()];
  }

  #source(name: string, entry: WireObject): DiscoveredMcpServer["source"] {
    switch (entry.source) {
      case "project_config": return "project_config";
      case "user_config": return "user_config";
      case "builtin": return "builtin";
    }
    if (entry.pluginId) return "builtin";
    return this.servers.some(server => server.name === name) ? "workbench" : "unknown";
  }

  async sendTurn(text: string, effort?: ReasoningEffort): Promise<void> {
    const threadId = this.nativeSessionId;
    if (!threadId || !this.getPid()) throw new Error("Codex thread is unavailable");
    if (this.#turn) throw new Error("A Codex turn is already active");
    const turn: { id?: string } = {};
    this.#turn = turn;
    try {
      await this.verifyMcp();
      const effectiveEffort = effort ?? this.config.reasoningEffort;
      const response = await this.#rpc("turn/start", {
        threadId, input: [{ type: "text", text, text_elements: [] }],
        ...(effectiveEffort ? { effort: effectiveEffort } : {}),
        approvalsReviewer: "user",
      });
      turn.id = string(object(response.turn).id) ?? turn.id;
    } catch (error) {
      if (this.#turn === turn) this.#turn = undefined;
      throw error;
    }
  }

  /** Live-steer an active Codex turn via native `turn/steer` RPC (adapted from T3 Code CodexAdapter.steerTurn). */
  async steerTurn(text: string): Promise<void> {
    const threadId = this.nativeSessionId;
    const expectedTurnId = this.#turn?.id;
    if (!threadId || !this.getPid() || !expectedTurnId) {
      throw new Error("Codex has no active turn to steer");
    }
    await this.#rpc("turn/steer", {
      threadId,
      expectedTurnId,
      input: [{ type: "text", text, text_elements: [] }],
    });
  }

  async interrupt(): Promise<void> {
    for (const id of [...this.#approvals.keys()]) {
      await this.resolveApproval(id, "cancel").catch(() => {});
    }
    if (this.#turn?.id && this.nativeSessionId) {
      await this.#rpc("turn/interrupt", { threadId: this.nativeSessionId, turnId: this.#turn.id });
    }
  }

  async reloadSkills(skills: readonly MountedSkillSource[]): Promise<boolean> {
    if (this.isolatedConfigDir) {
      syncMountedSkills(this.isolatedConfigDir, skills);
    }
    // Codex refreshes skills on thread/session load; return false so RuntimeManager performs restart_and_resume.
    return false;
  }

  async resolveApproval(id: NativeRequestId, decision: ResolveApprovalInput["decision"]): Promise<void> {
    const numericId = typeof id === "string" && String(Number(id)) === id ? Number(id) : undefined;
    const key = !this.#approvals.has(id) && numericId !== undefined ? numericId : id;
    const approval = this.#approvals.get(key);
    if (!approval) throw new Error("Codex approval is no longer pending");
    const action = { allow: "accept", deny: "decline", cancel: "cancel" }[decision];
    let result: WireObject = { decision: action };
    if (approval.method === "item/permissions/requestApproval") {
      const requested = object(approval.params.permissions);
      const permissions = decision === "allow"
        ? Object.fromEntries(Object.entries(requested).filter(([, value]) => value != null))
        : {};
      result = { permissions, scope: "turn" };
    } else if (approval.method === "mcpServer/elicitation/request") {
      result = { action, content: null, _meta: null };
    }
    this.#approvals.delete(key);
    await this.write({ id: key, result });
  }

  protected override onProcessExit(): void {
    this.#turn = undefined;
    this.#mcp.clear();
    this.#streamedText.clear();
    this.#toolStarts.clear();
    this.#expireApprovals();
  }

  #expireApprovals(): void {
    for (const id of this.#approvals.keys()) this.emit({ type: "approval_cancelled", nativeRequestId: id });
    this.#approvals.clear();
  }

  protected onFrame(frame: WireObject): void {
    const id = requestId(frame.id);
    const method = string(frame.method);
    const params = object(frame.params);
    if (id !== undefined) {
      if (!method) this.settleRequest(id, frame.result, frame.error);
      else if (Object.hasOwn(approvalMethods, method)) this.#requestApproval(id, method as ApprovalMethod, params);
      else void this.write({ id, error: { code: -32601, message: "Unsupported client request" } }).catch(() => {});
      return;
    }
    if (params.threadId && this.nativeSessionId && params.threadId !== this.nativeSessionId) return;
    switch (method) {
      case "turn/started":
        if (this.#turn) this.#turn.id = string(object(params.turn).id);
        break;
      case "item/agentMessage/delta": {
        const itemId = string(params.itemId);
        const delta = string(params.delta);
        if (delta) {
          if (itemId) this.#streamedText.set(itemId, (this.#streamedText.get(itemId) ?? "") + delta);
          this.emit({ type: "text_delta", itemId, delta: this.redact(delta), streamed: true });
        }
        break;
      }
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        const itemId = string(params.itemId);
        const delta = string(params.delta);
        if (delta) this.emit({ type: "thinking_delta", itemId, delta: this.redact(delta) });
        break;
      }
      case "item/reasoning/summaryPartAdded":
        this.emit({ type: "thinking_delta", itemId: string(params.itemId), delta: "\n" });
        break;
      case "thread/compacted":
        this.emit({ type: "status", status: "thinking" });
        break;
      case "item/commandExecution/outputDelta": {
        const toolCallId = string(params.itemId);
        const delta = string(params.delta);
        if (toolCallId && delta) this.emit({ type: "tool_output_delta", toolCallId, delta: this.redact(delta) });
        break;
      }
      case "item/started":
      case "item/completed":
        this.#item(object(params.item), method === "item/completed");
        break;
      case "thread/tokenUsage/updated": {
        const total = object(object(params.tokenUsage).total);
        const inputTokens = number(total.inputTokens) ?? 0;
        const outputTokens = number(total.outputTokens) ?? 0;
        this.emit({ type: "token_usage", usage: { inputTokens, outputTokens,
          totalTokens: number(total.totalTokens) ?? inputTokens + outputTokens } });
        break;
      }
      case "mcpServer/startupStatus/updated": {
        const name = string(params.name);
        if (!name) break;
        const error = string(params.error);
        const server: DiscoveredMcpServer = { name, status: mcpStatus(params.status),
          source: this.#source(name, params), tools: [], ...(error ? { error: this.redact(error) } : {}) };
        this.#mcp.set(name, server);
        this.emit({ type: "mcp_status", server });
        break;
      }
      case "serverRequest/resolved": {
        const resolved = requestId(params.requestId);
        if (resolved !== undefined && this.#approvals.delete(resolved)) {
          this.emit({ type: "approval_cancelled", nativeRequestId: resolved });
        }
        break;
      }
      case "turn/completed": {
        const turn = object(params.turn);
        if (this.#turn?.id && turn.id !== this.#turn.id) break;
        this.#turn = undefined;
        this.#streamedText.clear();
        this.#toolStarts.clear();
        this.#expireApprovals();
        const status = turn.status === "interrupted" ? "interrupted" : turn.status === "completed" ? "completed" : "error";
        const error = turn.error ? this.redact(message(turn.error, "Codex turn failed")) : undefined;
        this.emit({ type: "turn_completed", status, error });
        break;
      }
      case "error":
        this.emitError(message(params.error, "Codex reported an error"), params.willRetry === true);
        break;
    }
  }

  #requestApproval(id: NativeRequestId, method: ApprovalMethod, params: WireObject): void {
    const [kind, fallback] = approvalMethods[method];
    const toolName = string(params.serverName) ?? fallback;
    this.#approvals.set(id, { method, params });
    if (this.config.approvalMode === "auto") {
      void this.resolveApproval(id, "allow").catch(error => {
        this.emitError(error instanceof Error ? error.message : String(error));
      });
      return;
    }
    this.emit({
      type: "approval_request", nativeRequestId: id, kind, toolName: this.redact(toolName),
      summary: this.redact(string(params.command) ?? string(params.reason) ?? string(params.message) ?? fallback),
      details: this.redactData(params),
      availableDecisions: ["allow", "deny", "cancel"],
    });
  }

  #item(item: WireObject, completed: boolean): void {
    const id = string(item.id);
    if (!id) return;
    if (item.type === "agentMessage" && completed) {
      const streamed = this.#streamedText.get(id) ?? "";
      const text = string(item.text);
      if (text?.startsWith(streamed) && text.length > streamed.length) {
        this.emit({ type: "text_delta", itemId: id, delta: this.redact(text.slice(streamed.length)), streamed: false });
      }
      this.#streamedText.delete(id);
      return;
    }
    if (item.type === "reasoning") {
      if (!completed) this.emit({ type: "status", status: "thinking" });
      return;
    }
    if (item.type === "contextCompaction") {
      this.emit({
        type: "status",
        status: completed ? "thinking" : "compacting",
        ...(completed ? {} : { detail: "Compacting conversation context" }),
      });
      return;
    }
    let name: string;
    let input: unknown;
    let output: string | undefined;
    switch (item.type) {
      case "commandExecution":
        name = "command";
        input = { command: item.command, cwd: item.cwd };
        output = string(item.aggregatedOutput);
        break;
      case "fileChange":
        name = "file_change";
        input = item.changes;
        break;
      case "mcpToolCall":
        name = `mcp__${string(item.server) ?? "unknown"}__${string(item.tool) ?? "unknown"}`;
        input = item.arguments;
        output = item.error ? message(item.error, "MCP tool failed") : toolOutput(object(item.result).content);
        break;
      case "dynamicToolCall":
        name = string(item.tool) ?? "tool";
        input = item.arguments;
        output = toolOutput(item.contentItems);
        break;
      case "webSearch":
        name = "web_search";
        input = { query: item.query };
        break;
      default: return;
    }
    const isError = item.status === "failed" || item.status === "declined" || item.success === false ||
      (typeof item.exitCode === "number" && item.exitCode !== 0) || Boolean(item.error);
    const status: ToolCallRecord["status"] = item.status === "declined" ? "denied" :
      item.status === "interrupted" ? "interrupted" : isError ? "error" : completed ? "completed" : "running";
    const nowIso = new Date().toISOString();
    const startedAt = this.#toolStarts.get(id) ?? nowIso;
    if (!completed) this.#toolStarts.set(id, startedAt);
    else this.#toolStarts.delete(id);
    this.emit({
      type: "tool_call", toolCall: { id, name: this.redact(name), input: this.redactData(input),
        status, startedAt, ...(completed ? { completedAt: nowIso, isError } : {}),
        ...(output === undefined ? {} : { output: this.redact(output) }) },
    });
  }
}
