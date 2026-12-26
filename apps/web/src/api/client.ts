import { API_ROUTES } from "@hoa/contracts";
import type * as C from "@hoa/contracts";

type Bootstrap = Partial<C.LocalEnvironmentBootstrap> & { token?: string };
declare global {
  interface Window {
    hoaDesktop?: C.DesktopBridgeApi & {
      platform?: string;
      hasTitleBarOverlay?: boolean;
    };
    __HOA_BOOTSTRAP__?: Bootstrap | string;
  }
}

function discover() {
  const desktop = window.hoaDesktop?.getLocalEnvironmentBootstraps() ?? [];
  const injected = window.__HOA_BOOTSTRAP__;
  const config = desktop.find(b => b.ready && b.kind === "wsl") ?? desktop.find(b => b.ready)
    ?? (typeof injected === "object" ? injected : undefined);
  const url = new URL(location.href);
  const query = url.searchParams.get("token");
  const token = config ? config.bootstrapToken : document.querySelector<HTMLMetaElement>('meta[name="hoa-token"]')?.content
    || (typeof injected === "string" ? injected : injected?.token) || query || sessionStorage.getItem("hoa-token");
  if (token && !config) sessionStorage.setItem("hoa-token", token);
  if (query) {
    url.searchParams.delete("token");
    history.replaceState(history.state, "", url);
  }
  return { config, token };
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string,
              readonly details: Record<string, unknown>) {
    super(message);
  }
}
type Conflict<K extends string> = { conflict: K; message: string; details: Record<string, unknown> };
const id = encodeURIComponent;
const workspace = (key: string) => API_ROUTES.workspaces + "/" + id(key);
const session = (key: string) => API_ROUTES.sessions + "/" + id(key);

export class HoaApiClient {
  private environment = discover();

  get backendId() { return this.environment.config?.id; }

  refreshEnvironment() {
    const next = discover();
    if (JSON.stringify(next) === JSON.stringify(this.environment)) return false;
    this.environment = next;
    this.transcripts.clear();
    return true;
  }
  private socket?: WebSocket;
  private readonly transcripts = new Map<string, string>();
  private readonly listeners = new Map<string, (data: string) => void>();

  private async request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const { token, config } = this.environment;
    const response = await fetch(new URL(path, config?.httpBaseUrl || location.href), {
      method, cache: "no-store", redirect: "error",
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    let data;
    try { data = raw ? JSON.parse(raw) : undefined; }
    catch { throw new Error(`本地服务响应异常 (HTTP ${response.status})`); }
    if (!response.ok) {
      const error = typeof data?.error === "object" ? data.error : data;
      throw new ApiError(response.status, error?.code ?? data?.error ?? "",
        error?.message ?? data?.error ?? response.statusText, error?.details ?? data ?? {});
    }
    return data as T;
  }

  private async action<T, K extends string>(path: string, body: unknown, code: K): Promise<T | Conflict<K>> {
    try { return await this.request<T>(path, "POST", body); }
    catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === code) {
        return { conflict: code, message: e.message, details: e.details };
      }
      throw e;
    }
  }

  health = () => this.request<C.EnvironmentHealth>(API_ROUTES.health);
  bootstrap = () => this.request<C.BootstrapSnapshot>(API_ROUTES.bootstrap);
  checkAgentUpdates = (input: C.CheckAgentUpdatesInput = {}) =>
    this.request<C.EnvironmentHealth>(API_ROUTES.environment + "/agents/check-updates", "POST", input);
  updateAgent = (agentType: C.AgentType) =>
    this.request<C.AgentCliInfo>(API_ROUTES.environment + "/agents/" + id(agentType) + "/update", "POST");
  installAgent = (agentType: C.AgentType) =>
    this.request<C.AgentCliInfo>(API_ROUTES.environment + "/agents/" + id(agentType) + "/install", "POST");
  browseFs = (path = "", hidden = false) =>
    this.request<C.FsBrowseResponse>(`${API_ROUTES.fsBrowse}?path=${id(path)}&hidden=${hidden ? "1" : "0"}`);
  mkdirFs = (input: C.FsMkdirInput) => this.request<C.FsMkdirResponse>(API_ROUTES.fsMkdir, "POST", input);
  localFileContent = (path: string) =>
    this.request<C.FsFileContentResponse>(`${API_ROUTES.fsFileContent}?path=${id(path)}`);
  revealFs = (input: C.FsRevealInput) =>
    this.request<{ ok: boolean }>(API_ROUTES.fsReveal, "POST", input);
  createGroup = (input: C.CreateGroupInput) => this.request<C.CompetitionGroup>(API_ROUTES.groups, "POST", input);
  updateGroup = (key: string, input: C.UpdateGroupInput) => this.request<C.CompetitionGroup>(API_ROUTES.groups + "/" + id(key), "PATCH", input);
  deleteGroup = (key: string) => this.request<void>(API_ROUTES.groups + "/" + id(key), "DELETE");

  createWorkspace = (input: C.CreateWorkspaceInput) => this.request<C.Workspace>(API_ROUTES.workspaces, "POST", input);
  getWorkspace = (key: string) => this.request<C.WorkspaceDetailResponse>(workspace(key));
  updateWorkspace = (key: string, input: C.UpdateWorkspaceInput) => this.request<C.Workspace>(workspace(key), "PATCH", input);
  openWorkspace = (key: string) => this.request<C.Workspace>(workspace(key) + "/open", "POST");
  closeWorkspace = (key: string) => this.request<C.CloseWorkspaceResult>(workspace(key) + "/close", "POST");
  deleteWorkspace = (key: string) => this.request<void>(workspace(key), "DELETE");
  files = (key: string, path: string) => this.request<C.WorkspaceFileListResponse>(workspace(key) + "/files?path=" + id(path));
  fileContent = (key: string, path: string) => this.request<C.WorkspaceFileContentResponse>(workspace(key) + "/file-content?path=" + id(path));
  skills = (key: string) => this.request<C.WorkspaceSkillsResponse>(workspace(key) + "/skills");
  reloadSkills = (key: string) =>
    this.request<C.ReloadWorkspaceSkillsResponse>(workspace(key) + "/skills/reload", "POST");
  searchFiles = (key: string, query: string) =>
    this.request<C.WorkspaceFileSearchResponse>(workspace(key) + "/file-search?q=" + id(query));
  setPolicies = (key: string, input: C.UpdateWorkspaceMcpPoliciesInput) => this.request<C.WorkspaceMcpPolicy[]>(workspace(key) + "/mcp-policies", "PUT", input);
  createTerminal = (key: string, input: C.CreateTerminalInput = {}) => this.request<C.TerminalSessionInfo>(workspace(key) + "/terminals", "POST", input);
  deleteTerminal = (key: string, terminalId: string) => this.request<void>(workspace(key) + "/terminals/" + id(terminalId), "DELETE");

  createSession = (input: C.CreateSessionInput) => this.request<C.Session>(API_ROUTES.sessions, "POST", input);
  getSession = (key: string) => this.request<C.SessionDetailResponse>(session(key));
  updateSession = (key: string, input: Partial<Pick<C.Session, "title" | "hasUnread">>) => this.request<C.Session>(session(key), "PATCH", input);
  deleteSession = (key: string) => this.request<void>(session(key), "DELETE");
  forkSession = (key: string, input: C.ForkSessionInput = {}) =>
    this.action<C.ForkSessionResult, "UNAUTHORIZED_MCP_DETECTED">(session(key) + "/fork", input, "UNAUTHORIZED_MCP_DETECTED");
  clearSession = (key: string) => this.request<C.Session>(session(key) + "/clear", "POST");
  switchModel = (key: string, input: C.SwitchSessionModelInput) =>
    this.action<C.Session, "PROVIDER_CHANGE_CONFIRMATION_REQUIRED">(session(key) + "/switch-model", input, "PROVIDER_CHANGE_CONFIRMATION_REQUIRED");
  setOverrides = (key: string, input: C.UpdateSessionMcpOverridesInput) => this.request<C.SessionMcpOverride[]>(session(key) + "/mcp-overrides", "PUT", input);
  auditMcp = (key: string) => this.request<C.McpVerificationReport>(session(key) + "/audit-mcp", "POST");
  sendMessage = (key: string, input: C.SendMessageInput) =>
    this.action<C.SessionMessage, "UNAUTHORIZED_MCP_DETECTED">(session(key) + "/messages", input, "UNAUTHORIZED_MCP_DETECTED");
  cancel = (key: string) => this.request<void>(session(key) + "/cancel", "POST");
  queueMessage = (key: string, input: C.QueueMessageInput) =>
    this.request<C.QueuedSessionMessage>(session(key) + "/queue", "POST", input);
  updateQueuedMessage = (key: string, itemId: string, input: C.UpdateQueuedMessageInput) =>
    this.request<C.QueuedSessionMessage[]>(session(key) + "/queue/" + id(itemId), "PATCH", input);
  deleteQueuedMessage = (key: string, itemId: string) =>
    this.request<C.QueuedSessionMessage[]>(session(key) + "/queue/" + id(itemId), "DELETE");
  promoteQueuedMessage = (key: string, itemId: string) =>
    this.action<C.SessionMessage, "UNAUTHORIZED_MCP_DETECTED">(
      session(key) + "/queue/" + id(itemId) + "/promote",
      {},
      "UNAUTHORIZED_MCP_DETECTED",
    );

  models = () => this.request<C.ModelConnection[]>(API_ROUTES.models);
  createModel = (input: C.CreateModelConnectionInput) => this.request<C.ModelConnection>(API_ROUTES.models, "POST", input);
  updateModel = (key: string, input: C.UpdateModelConnectionInput) => this.request<C.ModelConnection>(API_ROUTES.models + "/" + id(key), "PATCH", input);
  deleteModel = (key: string) => this.request<void>(API_ROUTES.models + "/" + id(key), "DELETE");
  testModel = (key: string, input: C.TestModelConnectionInput) => this.request<C.TestModelConnectionResult>(API_ROUTES.models + "/" + id(key) + "/test", "POST", input);
  mcpServers = () => this.request<C.McpServerDef[]>(API_ROUTES.mcpServers);
  createServer = (input: C.CreateMcpServerInput) => this.request<C.McpServerDef>(API_ROUTES.mcpServers, "POST", input);
  updateServer = (key: string, input: C.UpdateMcpServerInput) => this.request<C.McpServerDef>(API_ROUTES.mcpServers + "/" + id(key), "PATCH", input);
  deleteServer = (key: string) => this.request<void>(API_ROUTES.mcpServers + "/" + id(key), "DELETE");
  mcpServices = () => this.request<C.McpServiceRuntime[]>(API_ROUTES.mcpServers + "/services");
  detectLocalMcp = (input: C.DetectMcpProjectInput) =>
    this.request<C.DetectMcpProjectResponse>(API_ROUTES.mcpServers + "/detect-local", "POST", input);
  startMcpService = (key: string) =>
    this.request<C.McpServiceRuntime>(API_ROUTES.mcpServers + "/" + id(key) + "/service/start", "POST");
  stopMcpService = (key: string) =>
    this.request<C.McpServiceRuntime>(API_ROUTES.mcpServers + "/" + id(key) + "/service/stop", "POST");
  restartMcpService = (key: string) =>
    this.request<C.McpServiceRuntime>(API_ROUTES.mcpServers + "/" + id(key) + "/service/restart", "POST");
  approvals = () => this.request<C.ApprovalRequest[]>(API_ROUTES.approvals);
  resolve = (key: string, input: C.ResolveApprovalInput) => this.request<C.ApprovalRequest>(API_ROUTES.approvals + "/" + id(key) + "/resolve", "POST", input);

  connect(dispatch: (event: C.ServerEvent) => void, status: (online: boolean) => void) {
    let disposed = false, delay = 500;
    let timer: number;
    const { config, token } = this.environment;
    const url = new URL(API_ROUTES.ws, config?.wsBaseUrl || config?.httpBaseUrl || location.href);
    url.protocol = ["https:", "wss:"].includes(url.protocol) ? "wss:" : "ws:";
    if (token) url.searchParams.set("token", token);
    const open = () => {
      const ws = this.socket = new WebSocket(url);
      ws.onopen = () => { if (!disposed) { delay = 500; status(true); } };
      ws.onclose = () => {
        if (disposed) return;
        status(false);
        timer = window.setTimeout(open, delay);
        delay = Math.min(delay * 2, 15000);
      };
      ws.onmessage = ({ data }) => {
        if (disposed) return;
        let event: C.ServerEvent;
        try { event = JSON.parse(data); } catch { return; }
        if (event.type === "terminal.output") {
          const key = event.terminalId;
          this.transcripts.set(key, ((this.transcripts.get(key) ?? "") + event.data).slice(-256000));
          this.listeners.get(key)?.(event.data);
        } else {
          if (event.type === "terminal.exited") this.transcripts.delete(event.terminalId);
          dispatch(event);
        }
      };
    };
    open();
    return () => { disposed = true; clearTimeout(timer); this.socket?.close(); };
  }

  subscribeTerminal(key: string, write: (data: string) => void) {
    this.listeners.set(key, write);
    write(this.transcripts.get(key) ?? "");
    return () => { this.listeners.delete(key); };
  }

  getTerminalTranscript(key: string): string {
    return this.transcripts.get(key) ?? "";
  }

  send(event: C.ClientEvent) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(event));
  }
}

export const api = new HoaApiClient();
