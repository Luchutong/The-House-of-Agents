import type {
  AgentType,
  ApprovalMode,
  AuthScheme,
  ModelProtocol,
  ReasoningEffort,
} from "./protocol.js";
import type {
  ApprovalRequest,
  CompetitionGroup,
  DiscoveredSkill,
  EnvironmentHealth,
  McpLocalProjectDetection,
  McpLocalServiceConfig,
  McpServerDef,
  McpServiceRuntime,
  McpTransportType,
  McpVerificationReport,
  ModelConnection,
  QueuedSessionMessage,
  Session,
  SessionActivity,
  SessionMcpOverride,
  SessionMessage,
  TerminalSessionInfo,
  Workspace,
  WorkspaceFileEntry,
  WorkspaceMcpPolicy,
} from "./domain.js";

export interface BootstrapSnapshot {
  environment: EnvironmentHealth;
  groups: CompetitionGroup[];
  workspaces: Workspace[];
  sessions: Session[];
  modelConnections: ModelConnection[];
  mcpServers: McpServerDef[];
  mcpServices: McpServiceRuntime[];
  pendingApprovals: ApprovalRequest[];
  activeTurnCount?: number;
  terminals: TerminalSessionInfo[];
}

export interface CreateGroupInput {
  name: string;
}

export interface UpdateGroupInput {
  name?: string;
  sortOrder?: number;
  archived?: boolean;
}

export interface CreateWorkspaceInput {
  name: string;
  rootPath: string;
  createDirectoryIfMissing?: boolean;
  groupId?: string | null;
  defaultAgentType?: AgentType;
  defaultModelConnectionId?: string | null;
  defaultReasoningEffort?: ReasoningEffort;
  defaultApprovalMode?: ApprovalMode;
  systemPrompt?: string;
  envVars?: Record<string, string>;
}

export interface UpdateWorkspaceInput {
  name?: string;
  groupId?: string | null;
  defaultAgentType?: AgentType;
  defaultModelConnectionId?: string | null;
  defaultReasoningEffort?: ReasoningEffort;
  defaultApprovalMode?: ApprovalMode;
  systemPrompt?: string;
  envVars?: Record<string, string>;
  starred?: boolean;
  archived?: boolean;
}

export interface CloseWorkspaceResult {
  workspace: Workspace;
  reclaimedPids: number[];
  stoppedSessionIds: string[];
  stoppedTerminalIds: string[];
}

export interface CreateSessionInput {
  workspaceId: string;
  title?: string;
  parentSessionId?: string | null;
  isSideChat?: boolean;
  agentType?: AgentType;
  modelConnectionId?: string | null;
  reasoningEffort?: ReasoningEffort;
  approvalMode?: ApprovalMode;
}

export interface ForkSessionInput {
  title?: string;
  isSideChat?: boolean;
  initialMessage?: string;
  allowUnauthorizedProjectMcp?: boolean;
}

export interface ForkSessionResult {
  session: Session;
  message?: SessionMessage;
}

export interface SwitchSessionModelInput {
  agentType?: AgentType;
  modelConnectionId?: string | null;
  reasoningEffort?: ReasoningEffort;
  approvalMode?: ApprovalMode;
  /** Must be true when changing API provider on a session that already has conversation history */
  confirmProviderChange?: boolean;
}

export interface SendMessageInput {
  content: string;
  /** Explicit override allowing detected project auto-discovery MCPs (default: false -> fail closed) */
  allowUnauthorizedProjectMcp?: boolean;
}

export interface QueueMessageInput {
  content: string;
}

export interface UpdateQueuedMessageInput {
  content?: string;
  direction?: "up" | "down";
}

export interface CheckAgentUpdatesInput {
  agentType?: AgentType;
  force?: boolean;
}

export interface CreateModelConnectionInput {
  name: string;
  baseUrl: string;
  protocol: ModelProtocol;
  modelId: string;
  authScheme?: AuthScheme;
  apiKey: string;
  contextWindow?: number;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: ReasoningEffort[] | null;
  defaultReasoningEffort?: ReasoningEffort | null;
}

export interface UpdateModelConnectionInput {
  name?: string;
  baseUrl?: string;
  protocol?: ModelProtocol;
  modelId?: string;
  authScheme?: AuthScheme;
  apiKey?: string;
  contextWindow?: number;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: ReasoningEffort[] | null;
  defaultReasoningEffort?: ReasoningEffort | null;
}

export interface TestModelConnectionInput {
  agentType: AgentType;
}

export interface TestModelConnectionResult {
  ok: boolean;
  agentType: AgentType;
  protocol: ModelProtocol;
  streamingOk: boolean;
  toolCallOk: boolean;
  toolResultOk: boolean;
  latencyMs: number;
  warnings: string[];
  error?: string;
}

export interface CreateMcpServerInput {
  name: string;
  description?: string;
  transport: McpTransportType;
  command?: string;
  args?: string[];
  url?: string;
  serviceConfig?: McpLocalServiceConfig | null;
  env?: Record<string, string>;
  secretEnv?: Record<string, string>;
}

export interface UpdateMcpServerInput {
  name?: string;
  description?: string;
  transport?: McpTransportType;
  command?: string;
  args?: string[];
  url?: string;
  serviceConfig?: McpLocalServiceConfig | null;
  env?: Record<string, string>;
  secretEnv?: Record<string, string>;
}

export interface DetectMcpProjectInput {
  path: string;
  port?: number;
}

export type DetectMcpProjectResponse = McpLocalProjectDetection;

export interface WorkspaceSkillsResponse {
  workspaceId: string;
  skills: DiscoveredSkill[];
}

export interface ReloadWorkspaceSkillsResponse extends WorkspaceSkillsResponse {
  reloadedSessions: number;
  pendingSessions: number;
}

export interface WorkspaceFileSearchResponse {
  workspaceId: string;
  query: string;
  files: string[];
}

export interface UpdateWorkspaceMcpPoliciesInput {
  policies: WorkspaceMcpPolicy[];
}

export interface UpdateSessionMcpOverridesInput {
  overrides: SessionMcpOverride[];
}

export interface ResolveApprovalInput {
  decision: "allow" | "deny" | "cancel";
  reason?: string;
}

export interface CreateTerminalInput {
  title?: string;
  cols?: number;
  rows?: number;
}

export interface SessionDetailResponse {
  session: Session;
  messages: SessionMessage[];
  mcpOverrides: SessionMcpOverride[];
  mcpReport: McpVerificationReport | null;
  approvals: ApprovalRequest[];
  activity?: SessionActivity | null;
  queuedMessages?: QueuedSessionMessage[];
}

export interface WorkspaceDetailResponse {
  workspace: Workspace;
  mcpPolicies: WorkspaceMcpPolicy[];
  sessions: Session[];
  terminals: TerminalSessionInfo[];
}

export interface WorkspaceFileListResponse {
  rootPath: string;
  relativePath: string;
  entries: WorkspaceFileEntry[];
}

export interface WorkspaceFileContentResponse {
  relativePath: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string;
}

export interface FsDirectoryEntry {
  name: string;
  path: string;
  isHidden: boolean;
}

export interface FsShortcut {
  label: string;
  path: string;
}

export interface FsBrowseResponse {
  currentPath: string;
  parentPath: string | null;
  homePath: string;
  shortcuts: FsShortcut[];
  entries: FsDirectoryEntry[];
}

export interface FsMkdirInput {
  parentPath: string;
  name: string;
}

export interface FsMkdirResponse {
  path: string;
}

export interface FsFileContentResponse {
  path: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string;
}

export interface FsRevealInput {
  path: string;
  openDirectory?: boolean;
}

export const API_ROUTES = {
  readiness: "/.well-known/hoa/desktop-readiness",
  health: "/api/health",
  bootstrap: "/api/bootstrap",
  environment: "/api/environment",
  fsBrowse: "/api/fs/browse",
  fsMkdir: "/api/fs/mkdir",
  fsFileContent: "/api/fs/file-content",
  fsReveal: "/api/fs/reveal",
  groups: "/api/groups",
  workspaces: "/api/workspaces",
  sessions: "/api/sessions",
  models: "/api/models",
  mcpServers: "/api/mcp-servers",
  approvals: "/api/approvals",
  ws: "/ws",
} as const;
