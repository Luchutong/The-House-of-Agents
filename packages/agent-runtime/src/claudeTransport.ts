import {
  SUPPORTED_REASONING_EFFORTS,
  type DiscoveredMcpServer, type ReasoningEffort, type ResolveApprovalInput, type ToolCallRecord,
} from "@hoa/contracts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  AgentProcess, array, mcpStatus, message, number, object, string, toolOutput, validateMcpServers,
  type WireObject,
} from "./agentProcess.js";
import { resolveClaudeResumeOptions } from "./claudeResume.js";
import { writePrivateFile } from "./secrets.js";
import { syncMountedSkills, type MountedSkillSource } from "./skillMount.js";
import {
  buildSafeChildEnv, type AgentLaunchConfig, type AgentTransport, type AuthorizedMcpServer, type NativeRequestId,
} from "./types.js";

function claudeMcpConfig(servers: readonly AuthorizedMcpServer[], env?: Record<string, string>): WireObject {
  validateMcpServers(servers);
  return Object.fromEntries(servers.map((server, index) => {
    function secret(value: string, field: number): string {
      const key = `HOA_MCP_${index}_${field}`;
      if (env) env[key] = value;
      return "${" + key + "}";
    }

    if (server.transport === "stdio") {
      const vars = { ...server.env };
      Object.entries(server.secretEnv ?? {}).forEach(([key, value], field) => {
        Object.defineProperty(vars, key, { value: env ? secret(value, field) : value, enumerable: true, configurable: true });
      });
      return [server.name, { type: "stdio", command: server.command, args: server.args ?? [], env: vars }];
    }
    const secretVars = Object.keys(server.secretEnv ?? {});
    const tokenName = server.bearerTokenEnvVar
      ?? (server.secretEnv?.MCP_BEARER_TOKEN !== undefined || server.env?.MCP_BEARER_TOKEN !== undefined
        ? "MCP_BEARER_TOKEN"
        : secretVars.length === 1
          ? secretVars[0]
          : undefined);
    const token = tokenName ? server.secretEnv?.[tokenName] ?? server.env?.[tokenName] : undefined;
    if (tokenName && token === undefined) throw new Error(`Missing bearer token for MCP server "${server.name}"`);
    return [server.name, {
      type: server.transport === "sse" ? "sse" : "http", url: server.url,
      ...(token === undefined ? {} : { headers: { Authorization: `Bearer ${env ? secret(token, 0) : token}` } }),
    }];
  }));
}

interface StreamBlock {
  type: string;
  id?: string;
  text: string;
  inputJson: string;
  reconciled?: boolean;
}

export class ClaudeTransport extends AgentProcess implements AgentTransport {
  #turnActive = false;
  #turnSent = false;
  #interrupted = false;
  #changingServers = false;
  #messageId: string | undefined;
  #settings: WireObject | null = null;
  readonly #blocks = new Map<number, StreamBlock>();
  readonly #tools = new Map<string, ToolCallRecord>();
  readonly #approvals = new Map<string, { input: WireObject; toolUseId?: string }>();

  async start(config: AgentLaunchConfig): Promise<void> {
    await this.startAgent(config, "claudeConfig", async () => {
      const env = buildSafeChildEnv(config.envVars, this.knownSecrets);
      env.CLAUDE_CONFIG_DIR = this.isolatedConfigDir!;
      env.ANTHROPIC_BASE_URL = config.modelConnection.baseUrl;
      env[config.modelConnection.authScheme === "bearer" ? "ANTHROPIC_AUTH_TOKEN" : "ANTHROPIC_API_KEY"] = config.apiKey;
      env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
      env.MCP_CONNECTION_NONBLOCKING = "0";
      if (!("ENABLE_TOOL_SEARCH" in env)) env.ENABLE_TOOL_SEARCH = "false";
      const mcpPath = join(env.CLAUDE_CONFIG_DIR, "mcp.json");
      writePrivateFile(mcpPath, JSON.stringify({ mcpServers: claudeMcpConfig(this.servers, env) }));
      syncMountedSkills(env.CLAUDE_CONFIG_DIR, config.mountedSkills ?? []);

      const nativeId = config.nativeSessionId ?? randomUUID();
      const resumeOptions = config.nativeSessionId
        ? resolveClaudeResumeOptions(env.CLAUDE_CONFIG_DIR, config.nativeSessionId)
        : undefined;
      if (config.nativeSessionId && resumeOptions && !resumeOptions.endsOnFailedRequest) {
        env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN = "1";
        env.CLAUDE_CODE_RESUME_REASON = "user_resume";
      }
      const modes = { manual: "manual", "auto-edits": "acceptEdits", auto: "bypassPermissions" } as const;
      this.launch(config.binaryPath ?? "claude", [
        "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--include-partial-messages",
        ...(config.approvalMode === "auto"
          ? ["--dangerously-skip-permissions"]
          : ["--permission-mode", modes[config.approvalMode], "--permission-prompt-tool", "stdio"]),
        "--setting-sources", "user",
        "--mcp-config", mcpPath, "--strict-mcp-config", "--model", config.modelConnection.modelId,
        ...(config.reasoningEffort && SUPPORTED_REASONING_EFFORTS["claude-code"].includes(config.reasoningEffort)
          ? ["--effort", config.reasoningEffort]
          : []),
        config.nativeSessionId ? "--resume" : "--session-id", nativeId,
        ...(resumeOptions?.resumeSessionAt ? ["--resume-session-at", resumeOptions.resumeSessionAt] : []),
        ...(config.systemPrompt?.trim() ? ["--append-system-prompt", config.systemPrompt] : []),
      ], env);
      await this.#control("initialize", { hooks: {} });
      this.#settings = await this.#control("get_settings");
      this.reportSession(nativeId);
      await this.verifyMcp();
    });
  }

  async #control(subtype: string, params: WireObject = {}): Promise<WireObject> {
    const id = randomUUID();
    return object(await this.request(id, {
      type: "control_request", request_id: id, request: { subtype, ...params },
    }, subtype));
  }

  getSettings(): Readonly<WireObject> | null { return this.#settings; }

  async getMcpStatus(): Promise<DiscoveredMcpServer[]> {
    const response = await this.#control("mcp_status");
    if (!Array.isArray(response.mcpServers)) throw new Error("Claude Code did not return an MCP inventory");
    return response.mcpServers.map(value => {
      const entry = object(value);
      const name = string(entry.name);
      if (!name) throw new Error("Claude Code returned an invalid MCP server name");
      const tools = array(entry.tools).flatMap(tool => {
        const toolName = string(tool) ?? string(object(tool).name);
        return toolName ? [toolName] : [];
      });
      const scope = string(entry.scope) ?? string(object(entry.config).scope);
      let source: DiscoveredMcpServer["source"] = this.servers.some(server => server.name === name) ? "workbench" : "unknown";
      if (scope === "project" || scope === "local" || entry.source === "project_config") source = "project_config";
      else if (scope === "user" || entry.source === "user_config") source = "user_config";
      else if (scope === "builtin" || entry.source === "builtin") source = "builtin";
      const error = string(entry.error);
      return { name, tools, source, status: mcpStatus(entry.status), ...(error ? { error: this.redact(error) } : {}) };
    });
  }

  async updateMcpServers(servers: readonly AuthorizedMcpServer[]): Promise<void> {
    if (this.#turnActive || this.#changingServers) throw new Error("Claude Code is busy");
    const runtimeConfig = claudeMcpConfig(servers);
    const diskConfig = claudeMcpConfig(servers, {});
    this.rememberMcpSecrets(servers);
    this.#changingServers = true;
    try {
      const result = await this.#control("mcp_set_servers", { servers: runtimeConfig });
      const errors = Object.values(object(result.errors));
      if (errors.length) throw new Error(this.redact(`Claude Code could not update MCP servers: ${errors.join("; ")}`));
      this.servers = [...servers];
      await this.verifyMcp();
      writePrivateFile(join(this.isolatedConfigDir!, "mcp.json"), JSON.stringify({ mcpServers: diskConfig }));
    } catch (error) {
      // A set request can apply partly before it reports an error.
      await this.stop();
      throw error;
    } finally {
      this.#changingServers = false;
    }
  }

  /**
   * Projects updated skills into the isolated CLAUDE_CONFIG_DIR and triggers Claude Code's
   * native `reload_plugins` control request so new/updated skills hot-reload in place without
   * restarting the process or losing context.
   */
  async reloadSkills(skills: readonly MountedSkillSource[]): Promise<boolean> {
    if (this.isolatedConfigDir) {
      syncMountedSkills(this.isolatedConfigDir, skills);
    }
    if (!this.getPid() || this.#turnActive || this.#changingServers) return false;
    try {
      await this.#control("reload_plugins");
      return true;
    } catch {
      return false;
    }
  }

  async sendTurn(text: string, effort?: ReasoningEffort): Promise<void> {
    if (!this.getPid() || !this.nativeSessionId) throw new Error("Claude Code is unavailable");
    if (this.#turnActive || this.#changingServers) throw new Error("Claude Code is busy");
    if (effort && effort !== this.config.reasoningEffort) throw new Error("Changing Claude Code effort requires a restart");
    this.#turnActive = true;
    try {
      await this.verifyMcp();
      this.#turnSent = true;
      await this.write({
        type: "user", session_id: "", parent_tool_use_id: null, message: { role: "user", content: text },
      });
    } catch (error) {
      this.#turnActive = false;
      this.#turnSent = false;
      throw error;
    }
  }

  /**
   * Live-steer an active Claude Code turn (adapted from T3 Code ClaudeAdapter.steerTurn).
   * Slash commands are declined so they run as a dedicated turn after settlement.
   */
  async steerTurn(text: string): Promise<void> {
    if (!this.getPid() || !this.nativeSessionId || !this.#turnActive || !this.#turnSent) {
      throw new Error("Claude Code has no active turn to steer");
    }
    const trimmed = text.trim();
    const isPathPrefixed = /^\/[^\s/]*\//u.test(trimmed);
    if (trimmed.startsWith("/") && !isPathPrefixed) {
      throw new Error("Slash commands cannot steer a running Claude Code turn");
    }
    await this.write({
      type: "user",
      session_id: this.nativeSessionId,
      parent_tool_use_id: null,
      uuid: randomUUID(),
      priority: "next",
      ...(isPathPrefixed ? { client_composed: true } : {}),
      message: { role: "user", content: text },
    });
  }

  async interrupt(): Promise<void> {
    if (!this.#turnSent) return;
    this.#interrupted = true;
    try {
      for (const id of [...this.#approvals.keys()]) {
        await this.resolveApproval(id, "cancel").catch(() => {});
      }
      await this.#control("interrupt");
    } catch (error) {
      this.#interrupted = false;
      throw error;
    }
  }

  async resolveApproval(id: NativeRequestId, decision: ResolveApprovalInput["decision"], reason?: string): Promise<void> {
    const requestId = String(id);
    const pending = this.#approvals.get(requestId);
    if (!pending) throw new Error("Claude Code approval is no longer pending");
    this.#approvals.delete(requestId);
    const response = decision === "allow" ? { behavior: "allow", updatedInput: pending.input }
      : { behavior: "deny", message: reason ?? (decision === "cancel" ? "Cancelled by the user" : "Denied by the user") };
    await this.write({ type: "control_response", response: { subtype: "success", request_id: requestId, response } });
    const tool = pending.toolUseId ? this.#tools.get(pending.toolUseId) : undefined;
    if (tool && (tool.status === "pending" || tool.status === "running")) {
      this.#emitTool({ ...tool, status: decision === "allow" ? "approved" : decision === "deny" ? "denied" : "interrupted" });
    }
  }

  protected override onProcessExit(): void {
    this.#settings = null;
    this.#resetTurn();
  }

  #resetTurn(): void {
    this.#turnActive = false;
    this.#turnSent = false;
    this.#interrupted = false;
    this.#messageId = undefined;
    this.#blocks.clear();
    this.#tools.clear();
    for (const id of this.#approvals.keys()) this.emit({ type: "approval_cancelled", nativeRequestId: id });
    this.#approvals.clear();
  }

  protected onFrame(frame: WireObject): void {
    switch (frame.type) {
      case "control_response": {
        const response = object(frame.response);
        const id = string(response.request_id);
        if (id !== undefined) this.settleRequest(id, response.response,
          response.subtype === "success" ? undefined : response.error ?? "Claude Code control request failed");
        break;
      }
      case "control_request":
        this.#requestApproval(frame);
        break;
      case "control_cancel_request": {
        const id = string(frame.request_id) ?? string(object(frame.request).request_id);
        if (id !== undefined && this.#approvals.delete(id)) this.emit({ type: "approval_cancelled", nativeRequestId: id });
        break;
      }
      case "system":
        if (frame.subtype === "init") {
          const id = string(frame.session_id);
          if (id) this.reportSession(id);
        } else if (frame.subtype === "status") {
          const status = string(frame.status) ?? "idle";
          const detail = string(frame.message) ?? string(frame.detail);
          this.emit({ type: "status", status: this.redact(status), ...(detail ? { detail: this.redact(detail) } : {}) });
        } else if (frame.subtype === "compact_boundary") {
          this.emit({ type: "status", status: "compacting", detail: "Compacting conversation context" });
        } else if (frame.subtype === "task_progress" || frame.subtype === "tool_progress") {
          const detail = string(frame.description) ?? string(frame.summary) ?? string(frame.tool_name);
          this.emit({ type: "status", status: "running_tool", ...(detail ? { detail: this.redact(detail) } : {}) });
        }
        break;
      case "stream_event":
        if (!frame.parent_tool_use_id) this.#stream(object(frame.event));
        break;
      case "assistant": {
        const parentId = string(frame.parent_tool_use_id);
        if (!parentId) {
          this.#assistant(frame);
        } else {
          for (const value of array(object(frame.message).content)) {
            const block = object(value);
            if (block.type === "tool_use") this.#toolUse(block, parentId);
          }
        }
        break;
      }
      case "user":
        for (const value of array(object(frame.message).content)) {
          const block = object(value);
          if (block.type === "tool_result") this.#toolResult(block);
        }
        break;
      case "result":
        this.#result(frame);
        break;
    }
  }

  #stream(event: WireObject): void {
    if (event.type === "message_start") {
      this.#messageId = string(object(event.message).id);
      this.#blocks.clear();
      return;
    }
    const index = number(event.index);
    if (index === undefined) return;
    if (event.type === "content_block_start") {
      const content = object(event.content_block);
      const type = string(content.type);
      if (!type) return;
      const block = {
        type,
        id: string(content.id),
        text: string(content.text) ?? string(content.thinking) ?? "",
        inputJson: "",
      };
      this.#blocks.set(index, block);
      if (type === "text" && block.text) {
        this.emit({ type: "text_delta", delta: this.redact(block.text), itemId: this.#messageId, streamed: true });
      } else if (type === "thinking") {
        if (block.text) this.emit({ type: "thinking_delta", delta: this.redact(block.text), itemId: this.#messageId });
        this.emit({ type: "status", status: "thinking" });
      }
      if (type === "tool_use") this.#toolUse(content);
      return;
    }
    const block = this.#blocks.get(index);
    if (!block) return;
    if (event.type === "content_block_delta") {
      const delta = object(event.delta);
      const text = string(delta.text);
      const thinking = string(delta.thinking);
      const json = string(delta.partial_json);
      if (delta.type === "text_delta" && text) {
        block.text += text;
        this.emit({ type: "text_delta", delta: this.redact(text), itemId: this.#messageId, streamed: true });
      } else if (delta.type === "thinking_delta" && thinking) {
        block.text += thinking;
        this.emit({ type: "thinking_delta", delta: this.redact(thinking), itemId: this.#messageId });
      } else if (delta.type === "input_json_delta" && json) {
        block.inputJson += json;
      }
    } else if (event.type === "content_block_stop" && block.id && block.inputJson) {
      const tool = this.#tools.get(block.id);
      if (tool) {
        let input: unknown;
        try { input = JSON.parse(block.inputJson); } catch { return; }
        this.#emitTool({ ...tool, input });
      }
    }
  }

  #assistant(frame: WireObject): void {
    const assistant = object(frame.message);
    const id = string(assistant.id);
    if (id && this.#messageId && id !== this.#messageId) this.#blocks.clear();
    if (id) this.#messageId = id;
    const matched = new Set<StreamBlock>();
    for (const value of array(assistant.content)) {
      const block = object(value);
      if (block.type === "text") {
        const text = string(block.text) ?? "";
        const candidates = [...this.#blocks.values()].filter(candidate =>
          candidate.type === "text" && !matched.has(candidate) && text.startsWith(candidate.text));
        const streamed = candidates.find(candidate => !candidate.reconciled) ?? candidates[0];
        if (streamed) {
          matched.add(streamed);
          streamed.reconciled = true;
        }
        const suffix = text.slice(streamed?.text.length ?? 0);
        if (streamed) streamed.text = text;
        if (suffix) this.emit({ type: "text_delta", delta: this.redact(suffix), itemId: id, streamed: false });
      } else if (block.type === "thinking") {
        const text = string(block.thinking) ?? "";
        const candidates = [...this.#blocks.values()].filter(candidate =>
          candidate.type === "thinking" && !matched.has(candidate) && text.startsWith(candidate.text));
        const streamed = candidates.find(candidate => !candidate.reconciled) ?? candidates[0];
        if (streamed) {
          matched.add(streamed);
          streamed.reconciled = true;
        }
        const suffix = text.slice(streamed?.text.length ?? 0);
        if (streamed) streamed.text = text;
        if (suffix) this.emit({ type: "thinking_delta", delta: this.redact(suffix), itemId: id });
      } else if (block.type === "tool_use") {
        this.#toolUse(block);
      }
    }
    if (frame.error) this.emitError(message(frame.error, "Claude Code reported an assistant error"));
  }

  #toolUse(block: WireObject, parentToolCallId?: string): void {
    const id = string(block.id);
    const name = string(block.name);
    if (!id || !name) return;
    const previous = this.#tools.get(id);
    const input = block.input ?? previous?.input ?? {};
    if (previous && JSON.stringify(previous.input) === JSON.stringify(input)) return;
    this.#emitTool({
      id,
      name,
      input,
      status: previous?.status ?? "running",
      startedAt: previous?.startedAt ?? new Date().toISOString(),
      ...(parentToolCallId ?? previous?.parentToolCallId
        ? { parentToolCallId: parentToolCallId ?? previous?.parentToolCallId }
        : {}),
    });
  }

  #toolResult(block: WireObject): void {
    const id = string(block.tool_use_id);
    if (!id) return;
    const tool = this.#tools.get(id);
    const isError = block.is_error === true;
    const nowIso = new Date().toISOString();
    this.#emitTool({
      id, name: tool?.name ?? "tool", input: tool?.input,
      status: tool?.status === "denied" || tool?.status === "interrupted" ? tool.status : isError ? "error" : "completed",
      output: toolOutput(block.content), isError,
      startedAt: tool?.startedAt ?? nowIso,
      completedAt: nowIso,
      ...(tool?.parentToolCallId ? { parentToolCallId: tool.parentToolCallId } : {}),
    });
  }

  #emitTool(tool: ToolCallRecord): void {
    this.#tools.set(tool.id, tool);
    this.emit({ type: "tool_call", toolCall: { ...tool, name: this.redact(tool.name), input: this.redactData(tool.input),
      output: tool.output === undefined ? undefined : this.redact(tool.output) } });
  }

  #requestApproval(frame: WireObject): void {
    const id = string(frame.request_id);
    if (id === undefined) return;
    const request = object(frame.request);
    if (request.subtype !== "can_use_tool") {
      void this.write({ type: "control_response", response: {
        subtype: "error", request_id: id, error: "Unsupported client request",
      } }).catch(() => {});
      return;
    }
    const input = object(request.input);
    const toolName = string(request.tool_name) ?? "tool";
    const toolUseId = string(request.tool_use_id);
    this.#approvals.set(id, { input, toolUseId });
    if (this.config.approvalMode === "auto") {
      if (toolUseId) this.#emitTool({ id: toolUseId, name: toolName, input, status: "running" });
      void this.resolveApproval(id, "allow").catch(error => {
        this.emitError(error instanceof Error ? error.message : String(error));
      });
      return;
    }
    if (toolUseId) this.#emitTool({ id: toolUseId, name: toolName, input, status: "pending" });
    this.emit({
      type: "approval_request", nativeRequestId: id,
      kind: toolName === "Bash" ? "command" : ["Edit", "Write", "NotebookEdit"].includes(toolName) ? "file_change" : "tool",
      toolName: this.redact(toolName),
      summary: this.redact(string(input.command) ?? string(request.decision_reason) ?? toolName),
      details: this.redactData(request),
      availableDecisions: ["allow", "deny", "cancel"],
    });
  }

  #result(frame: WireObject): void {
    const usage = object(frame.usage);
    if (frame.usage) {
      const inputTokens = (number(usage.input_tokens) ?? 0) + (number(usage.cache_read_input_tokens) ?? 0) +
        (number(usage.cache_creation_input_tokens) ?? 0);
      const outputTokens = number(usage.output_tokens) ?? 0;
      this.emit({ type: "token_usage", usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } });
    }
    const interrupted = this.#interrupted || frame.subtype === "interrupted";
    const failed = frame.is_error === true || frame.subtype !== "success";
    const errors = array(frame.errors).map(value => message(value, "")).filter(Boolean);
    const error = failed && !interrupted
      ? this.redact(errors.join("\n") || message(frame.result, "Claude Code turn failed")) : undefined;
    this.#resetTurn();
    const status = interrupted ? "interrupted" : failed ? "error" : "completed";
    this.emit({ type: "turn_completed", status, error });
  }
}
