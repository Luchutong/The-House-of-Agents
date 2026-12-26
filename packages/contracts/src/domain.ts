import type {
  AgentType,
  ApprovalMode,
  AuthScheme,
  ModelProtocol,
  ReasoningEffort,
  SessionStatus,
} from "./protocol.js";

export interface CompetitionGroup {
  id: string;
  name: string;
  sortOrder: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ModelCapabilities {
  streaming: boolean;
  toolCalling: boolean;
  reasoning: boolean;
  /** Optional explicit list of supported reasoning effort levels (overrides auto-detected vendor preset) */
  supportedReasoningEfforts?: ReasoningEffort[];
  /** Optional explicit default reasoning effort level */
  defaultReasoningEffort?: ReasoningEffort;
  contextWindow?: number;
  lastTestedAt?: string;
  lastTestError?: string;
}

export interface ModelConnection {
  id: string;
  name: string;
  baseUrl: string;
  protocol: ModelProtocol;
  modelId: string;
  authScheme: AuthScheme;
  /** Opaque local secret reference ID; raw API keys are NEVER exposed to clients or logs. */
  secretRef: string;
  hasSecret: boolean;
  contextWindow: number;
  supportsReasoning: boolean;
  capabilities: ModelCapabilities;
  createdAt: string;
  updatedAt: string;
}

export type McpTransportType = "stdio" | "http" | "sse";

export type McpServiceStatus = "stopped" | "starting" | "running" | "error";

export interface McpLocalServiceConfig {
  /** Executable used to launch a local MCP server process (e.g. ".venv/bin/agentic-pwndbg" or "uv") */
  command: string;
  args: string[];
  /** Working directory for launching the local MCP server */
  cwd?: string;
  /** Optional HTTP readiness check URL (defaults to server.url for http transport) */
  healthUrl?: string;
  /** Optional non-secret environment variables for the service process */
  env?: Record<string, string>;
  /** Automatically start this local service when a session enables it */
  autoStart?: boolean;
}

export interface McpServiceRuntime {
  mcpServerId: string;
  status: McpServiceStatus;
  pid: number | null;
  startedAt: string | null;
  lastError: string | null;
  lastExitCode: number | null;
  recentLogs: string[];
}

export interface McpLocalProjectDetection {
  detected: boolean;
  projectDir: string;
  suggestedName: string;
  suggestedDescription: string;
  transport: McpTransportType;
  url?: string;
  command?: string;
  args?: string[];
  serviceConfig?: McpLocalServiceConfig;
  notes: string[];
}

export interface McpServerDef {
  id: string;
  /** Unique server name passed to Agent MCP registries */
  name: string;
  description: string;
  transport: McpTransportType;
  command?: string;
  args: string[];
  url?: string;
  /** Optional local service launcher config for one-click start/stop of local HTTP MCP servers */
  serviceConfig?: McpLocalServiceConfig | null;
  /** Non-secret environment variables */
  env: Record<string, string>;
  /** Secret references mapped to env var names (resolved only at child process launch) */
  secretEnvRefs: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export type SkillSourceKind = "workspace" | "claude_user" | "codex_user" | "agents_user";

export interface DiscoveredSkill {
  id: string;
  name: string;
  slashName: string;
  description: string;
  source: SkillSourceKind;
  filePath: string;
}

export interface WorkspaceMcpPolicy {
  mcpServerId: string;
  allowed: boolean;
  enabledByDefault: boolean;
}

export interface SessionMcpOverride {
  mcpServerId: string;
  enabled: boolean;
  /** True if this server was outside workspace allowlist and explicitly authorized for this session */
  explicitlyAuthorized: boolean;
}

export interface Workspace {
  id: string;
  groupId: string | null;
  name: string;
  /** Plain Linux directory path (no Git repo required) */
  rootPath: string;
  defaultAgentType: AgentType;
  defaultModelConnectionId: string | null;
  defaultReasoningEffort: ReasoningEffort;
  defaultApprovalMode: ApprovalMode;
  systemPrompt: string;
  envVars: Record<string, string>;
  starred: boolean;
  archived: boolean;
  /** True when the workspace currently has an active runtime state */
  isOpen: boolean;
  /** Paths of other workspaces that share or overlap rootPath */
  overlappingWorkspaceIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PendingSessionConfig {
  agentType?: AgentType;
  modelConnectionId?: string | null;
  reasoningEffort?: ReasoningEffort;
  requiresRestart: boolean;
  providerChanged: boolean;
  providerChangeConfirmed: boolean;
  canPreserveContext: boolean;
  notice?: string;
}

export interface TokenUsageSummary {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface SessionRuntimeSummary {
  processActive: boolean;
  pid: number | null;
  processGeneration: number;
  isolatedConfigDir: string | null;
  activeAgentType: AgentType;
  activeModelConnectionId: string | null;
  activeModelBaseUrl: string | null;
  activeModelId: string | null;
  activeSecretRef: string | null;
  activeMcpServerIds: string[];
}

export interface Session {
  id: string;
  workspaceId: string;
  title: string;
  /** Optional source session ID when created via /btw, /side, or /fork */
  parentSessionId?: string | null;
  /** True when created as a concurrent side chat (/btw or /side) */
  isSideChat?: boolean;
  agentType: AgentType;
  modelConnectionId: string | null;
  reasoningEffort: ReasoningEffort;
  approvalMode: ApprovalMode;
  status: SessionStatus;
  nativeSessionId: string | null;
  pendingConfig: PendingSessionConfig | null;
  hasUnread: boolean;
  interruptedOnRestart: boolean;
  lastError: string | null;
  tokenUsage: TokenUsageSummary;
  runtime: SessionRuntimeSummary;
  createdAt: string;
  updatedAt: string;
}

export type MessageRole = "user" | "assistant" | "system";

export interface ToolCallRecord {
  id: string;
  name: string;
  input: unknown;
  status: "pending" | "approved" | "denied" | "running" | "completed" | "error" | "interrupted";
  output?: string;
  isError?: boolean;
  startedAt?: string;
  completedAt?: string;
  parentToolCallId?: string;
}

export type SessionActivityPhase =
  | "starting_mcp"
  | "launching_agent"
  | "verifying_mcp"
  | "thinking"
  | "running_tool"
  | "compacting"
  | "responding"
  | "waiting_approval";

export interface SessionActivity {
  sessionId: string;
  messageId?: string;
  phase: SessionActivityPhase;
  label: string;
  detail?: string;
  startedAt: string;
  updatedAt: string;
}

export type MessageTimelineSegment =
  | {
      id: string;
      kind: "text";
      text: string;
      itemId?: string;
      createdAt: string;
      updatedAt: string;
    }
  | {
      id: string;
      kind: "thinking";
      text: string;
      itemId?: string;
      createdAt: string;
      updatedAt: string;
    }
  | {
      id: string;
      kind: "tool";
      toolCallId: string;
      createdAt: string;
    };

export interface SessionMessage {
  id: string;
  sessionId: string;
  role: MessageRole;
  content: string;
  thinking?: string;
  toolCalls: ToolCallRecord[];
  /** Chronological turn segments (text, thinking, tool calls) for T3-style staged timeline rendering */
  segments?: MessageTimelineSegment[];
  modelConnectionId: string | null;
  modelId: string | null;
  status: "streaming" | "completed" | "interrupted" | "error";
  createdAt: string;
  updatedAt: string;
}

export interface QueuedSessionMessage {
  id: string;
  sessionId: string;
  content: string;
  createdAt: string;
}

export interface ApprovalRequest {
  id: string;
  workspaceId: string;
  workspaceName: string;
  sessionId: string;
  sessionTitle: string;
  agentType: AgentType;
  processGeneration: number;
  nativeRequestId: string;
  kind: "command" | "file_change" | "tool" | "permissions" | "mcp_override";
  toolName: string;
  summary: string;
  details: Record<string, unknown>;
  availableDecisions: readonly ("allow" | "deny" | "cancel")[];
  status: "pending" | "allowed" | "denied" | "cancelled" | "expired";
  createdAt: string;
  resolvedAt: string | null;
}

export interface DiscoveredMcpServer {
  name: string;
  status: "connected" | "failed" | "starting" | "unknown";
  source: "workbench" | "project_config" | "user_config" | "builtin" | "unknown";
  tools: string[];
  error?: string;
}

export interface ProjectAutoDiscoveryFinding {
  sourceFile: string;
  serverName: string;
  kind: "codex-project-config" | "claude-mcp-json" | "claude-project-settings";
  authorized: boolean;
}

export interface McpVerificationReport {
  sessionId: string;
  workspaceId: string;
  verified: boolean;
  verificationStatus: "verified" | "unauthorized_detected" | "unverifiable";
  configuredServerNames: string[];
  connectedServerNames: string[];
  discoveredServers: DiscoveredMcpServer[];
  projectFindings: ProjectAutoDiscoveryFinding[];
  unauthorizedServers: Array<{
    name: string;
    source: string;
    detail: string;
  }>;
  checkedAt: string;
}

export interface TerminalSessionInfo {
  id: string;
  workspaceId: string;
  title: string;
  cwd: string;
  shell: string;
  pid: number | null;
  alive: boolean;
  createdAt: string;
}

export type AgentInstallMethod =
  | "native"
  | "npm-global"
  | "pnpm-global"
  | "bun-global"
  | "yarn-global"
  | "homebrew"
  | "unknown"
  | "not-installed";

export interface AgentMaintenanceState {
  phase: "idle" | "checking" | "updating" | "installing" | "succeeded" | "failed";
  action: "check" | "update" | "install" | null;
  command: string | null;
  progressLine: string | null;
  recentLogs: string[];
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface AgentCliInfo {
  agentType: AgentType;
  installed: boolean;
  binaryPath: string | null;
  realBinaryPath?: string | null;
  version: string | null;
  installMethod?: AgentInstallMethod;
  latestVersion?: string | null;
  updateAvailable?: boolean;
  canUpdate?: boolean;
  updateCommand?: string | null;
  installCommand?: string | null;
  latestCheckedAt?: string | null;
  maintenance?: AgentMaintenanceState;
  error?: string;
}

export interface EnvironmentHealth {
  platform: string;
  arch: string;
  isWsl: boolean;
  wslDistroName: string | null;
  nodeVersion: string;
  hoaHome: string;
  /** Real home directory of the backend Linux user (used for expanding ~/ file links) */
  homeDir?: string;
  agents: AgentCliInfo[];
  onlineFeaturesDisabled: true;
  checkedAt: string;
}

export interface WorkspaceFileEntry {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: string;
}
