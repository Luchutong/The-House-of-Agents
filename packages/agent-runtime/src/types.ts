import type {
  ApprovalMode, ApprovalRequest, DiscoveredMcpServer, McpServerDef, McpVerificationReport,
  ModelConnection, ReasoningEffort, ResolveApprovalInput, TokenUsageSummary, ToolCallRecord,
} from "@hoa/contracts";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import type { MountedSkillSource } from "./skillMount.js";

/** MCP servers are selected and authorized by the caller before launch. */
export type AuthorizedMcpServer = Pick<McpServerDef, "name" | "transport"> &
  Partial<Pick<McpServerDef, "id" | "command" | "args" | "url" | "env">> & {
    /** Raw values resolved from secret references for this process only. */
    secretEnv?: Record<string, string>;
    bearerTokenEnvVar?: string;
  };

export interface AgentLaunchConfig {
  hoaHome: string;
  workspaceId: string;
  workspaceRoot: string;
  sessionId: string;
  modelConnection: Pick<ModelConnection, "name" | "baseUrl" | "modelId" | "protocol" | "authScheme">;
  apiKey: string;
  reasoningEffort?: ReasoningEffort;
  approvalMode: ApprovalMode;
  mcpServers?: readonly AuthorizedMcpServer[];
  mountedSkills?: readonly MountedSkillSource[];
  systemPrompt?: string;
  envVars?: Readonly<Record<string, string>>;
  nativeSessionId?: string | null;
  allowUnauthorizedProjectMcp?: boolean;
  knownSecrets?: Iterable<string>;
  binaryPath?: string;
  requestTimeoutMs?: number;
}

export type NativeRequestId = string | number;

export type NormalizedAgentEvent =
  | { type: "session"; nativeSessionId: string }
  | { type: "text_delta"; delta: string; itemId?: string; streamed: boolean }
  | { type: "thinking_delta"; delta: string; itemId?: string }
  | { type: "tool_call"; toolCall: ToolCallRecord }
  | { type: "tool_output_delta"; toolCallId: string; delta: string }
  | {
      type: "approval_request";
      nativeRequestId: NativeRequestId;
      kind: ApprovalRequest["kind"];
      toolName: string;
      summary: string;
      details: Record<string, unknown>;
      availableDecisions: ApprovalRequest["availableDecisions"];
    }
  | { type: "approval_cancelled"; nativeRequestId: NativeRequestId }
  | { type: "token_usage"; usage: TokenUsageSummary }
  | { type: "mcp_status"; server: DiscoveredMcpServer }
  | { type: "mcp_report"; report: McpVerificationReport }
  | { type: "status"; status: string; detail?: string }
  | { type: "turn_completed"; status: "completed" | "interrupted" | "error"; error?: string }
  | { type: "error"; message: string; willRetry?: boolean }
  | { type: "stderr"; message: string }
  | { type: "exit"; exitCode: number | null; signal: NodeJS.Signals | null };

export interface AgentTransport {
  start(config: AgentLaunchConfig): Promise<void>;
  sendTurn(text: string, effort?: ReasoningEffort): Promise<void>;
  steerTurn?(text: string): Promise<void>;
  interrupt(): Promise<void>;
  resolveApproval(id: NativeRequestId, decision: ResolveApprovalInput["decision"], reason?: string): Promise<void>;
  getMcpStatus(): Promise<DiscoveredMcpServer[]>;
  getMcpVerificationReport?(): Promise<McpVerificationReport>;
  updateMcpServers?(servers: readonly AuthorizedMcpServer[]): Promise<void>;
  reloadSkills?(skills: readonly MountedSkillSource[]): Promise<boolean>;
  stop(): Promise<void>;
  getPid(): number | null;
  getNativeSessionId(): string | null;
  getIsolatedConfigDir(): string | null;
  onEvent(listener: (event: NormalizedAgentEvent) => void): () => void;
}

const managedEnv = new Set([
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL",
  "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "T3CODE_HOME",
  "HOA_MODEL_API_KEY", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "MCP_CONNECTION_NONBLOCKING",
  "PATH", "HOME", "USER", "LANG", "TERM", "BASH_ENV", "ENV", "NODE_OPTIONS", "PYTHONPATH", "PYTHONHOME",
]);

export function isSensitiveEnvName(name: string): boolean {
  const key = name.toUpperCase();
  return /(?:^|_)(?:API_?KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?)(?:_|$)/.test(key);
}

export function buildSafeChildEnv(
  workspaceEnv: Readonly<Record<string, string>> = {},
  knownSecrets: Iterable<string> = [],
): Record<string, string> {
  const home = homedir();
  const env = {
    PATH: [join(home, ".local/bin"), "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
    HOME: home,
    USER: userInfo().username,
    LANG: process.env.LANG || "C.UTF-8",
    TERM: process.env.TERM || "xterm-256color",
  } as Record<string, string>;
  const secrets = [...knownSecrets].filter(Boolean);
  for (const [name, value] of Object.entries(workspaceEnv)) {
    const key = name.toUpperCase();
    if (!/^[a-z_][a-z0-9_]*$/i.test(name) || managedEnv.has(key) ||
        key.startsWith("LD_") || key.startsWith("CLAUDE_CODE_") || key === "NODE_PATH" ||
        isSensitiveEnvName(name) || value.includes("\0") ||
        secrets.some(secret => value.includes(secret))) continue;
    env[name] = value;
  }
  return env;
}
