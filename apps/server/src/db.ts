import type {
  ApprovalMode, ApprovalRequest, CompetitionGroup, McpServerDef, McpVerificationReport,
  ModelConnection, ModelProtocol, Session, SessionMcpOverride, SessionMessage, Workspace, WorkspaceMcpPolicy,
} from "@hoa/contracts";
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export interface SessionState {
  pendingApprovalMode?: ApprovalMode;
  pendingProvider?: ProviderIdentity | null;
  contextProvider?: ProviderIdentity;
  mcpReport?: McpVerificationReport;
  inheritedContext?: string;
}

export interface ProviderIdentity {
  id: string;
  baseUrl: string;
  protocol: ModelProtocol;
}

type Table = "competition_groups" | "model_connections" | "mcp_servers" | "workspaces"
  | "sessions" | "messages" | "approvals" | "workspace_mcp_policies" | "session_mcp_overrides";

export function interruptTools(message: SessionMessage, timestamp = new Date().toISOString()): SessionMessage["toolCalls"] {
  return message.toolCalls.map(tool => ["pending", "approved", "running"].includes(tool.status)
    ? { ...tool, status: "interrupted", completedAt: tool.completedAt ?? timestamp } : tool);
}

export class SqliteStore {
  readonly path: string;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(hoaHome: string) {
    const dir = join(hoaHome, "database");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error("Unsafe database directory");
    this.path = join(dir, "hoa.sqlite");
    const existing = lstatSync(this.path, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw new Error("Unsafe database file");
    this.db = new DatabaseSync(this.path);
    try {
      chmodSync(this.path, 0o600);
      this.db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS competition_groups (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS model_connections (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS mcp_servers (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS workspaces (
          id TEXT PRIMARY KEY,
          group_id TEXT REFERENCES competition_groups(id) ON DELETE RESTRICT,
          model_connection_id TEXT REFERENCES model_connections(id) ON DELETE RESTRICT,
          data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          model_connection_id TEXT REFERENCES model_connections(id) ON DELETE RESTRICT,
          data TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT '{}'
        );
        CREATE TABLE IF NOT EXISTS workspace_mcp_policies (
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          mcp_server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
          data TEXT NOT NULL,
          PRIMARY KEY (workspace_id, mcp_server_id)
        );
        CREATE TABLE IF NOT EXISTS session_mcp_overrides (
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          mcp_server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
          data TEXT NOT NULL,
          PRIMARY KEY (session_id, mcp_server_id)
        );
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS approvals (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          data TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_by_workspace ON sessions(workspace_id);
        CREATE INDEX IF NOT EXISTS messages_by_session ON messages(session_id);
        CREATE INDEX IF NOT EXISTS approvals_by_session ON approvals(session_id);
      `);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private all<T>(table: Table, owner?: { column: "session_id" | "workspace_id"; id: string }): T[] {
    const where = owner ? `WHERE ${owner.column} = ?` : "";
    return this.db.prepare(`SELECT data FROM ${table} ${where} ORDER BY rowid`)
      .all(...(owner ? [owner.id] : [])).map(row => JSON.parse(String(row.data)) as T);
  }

  private get<T>(table: Table, id: string): T | undefined {
    const row = this.db.prepare(`SELECT data FROM ${table} WHERE id = ?`).get(id);
    return row ? JSON.parse(String(row.data)) as T : undefined;
  }

  private put<T extends { id: string }>(table: Table, value: T, relations: Record<string, SQLInputValue> = {}): T {
    const columns = Object.keys(relations);
    const fields = ["id", "data", ...columns];
    this.db.prepare(`
      INSERT INTO ${table} (${fields.join(", ")}) VALUES (${fields.map(() => "?").join(", ")})
      ON CONFLICT (id) DO UPDATE SET ${fields.slice(1).map(field => `${field} = excluded.${field}`).join(", ")}
    `).run(value.id, JSON.stringify(value), ...Object.values(relations));
    return value;
  }

  private remove(table: Table, id: string): boolean {
    return this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes > 0;
  }

  listGroups(): CompetitionGroup[] {
    return this.all<CompetitionGroup>("competition_groups").sort((a, b) => a.sortOrder - b.sortOrder);
  }
  getGroup(id: string) { return this.get<CompetitionGroup>("competition_groups", id); }
  saveGroup(group: CompetitionGroup) { return this.put("competition_groups", group); }
  deleteGroup(id: string) {
    return this.transaction(() => {
      for (const workspace of this.listWorkspaces()) {
        if (workspace.groupId === id) this.saveWorkspace({ ...workspace, groupId: null, updatedAt: new Date().toISOString() });
      }
      return this.remove("competition_groups", id);
    });
  }

  listModelConnections() { return this.all<ModelConnection>("model_connections"); }
  getModelConnection(id: string) { return this.get<ModelConnection>("model_connections", id); }
  saveModelConnection(model: ModelConnection) {
    // Whitelist persisted fields so a caller cannot accidentally store an API key.
    const { id, name, baseUrl, protocol, modelId, authScheme, secretRef, hasSecret,
      contextWindow, supportsReasoning, capabilities, createdAt, updatedAt } = model;
    return this.put("model_connections", { id, name, baseUrl, protocol, modelId, authScheme, secretRef,
      hasSecret, contextWindow, supportsReasoning, capabilities, createdAt, updatedAt });
  }
  deleteModelConnection(id: string) { return this.remove("model_connections", id); }

  listMcpServers() { return this.all<McpServerDef>("mcp_servers"); }
  getMcpServer(id: string) { return this.get<McpServerDef>("mcp_servers", id); }
  saveMcpServer(server: McpServerDef) {
    const { id, name, description, transport, command, args, url, serviceConfig, env, secretEnvRefs, createdAt, updatedAt } = server;
    return this.put("mcp_servers", { id, name, description, transport, command, args, url, serviceConfig, env,
      secretEnvRefs, createdAt, updatedAt }, { name });
  }
  deleteMcpServer(id: string) { return this.remove("mcp_servers", id); }

  listWorkspaces() { return this.all<Workspace>("workspaces"); }
  getWorkspace(id: string) { return this.get<Workspace>("workspaces", id); }
  saveWorkspace(workspace: Workspace) {
    return this.put("workspaces", workspace, {
      group_id: workspace.groupId, model_connection_id: workspace.defaultModelConnectionId,
    });
  }
  deleteWorkspace(id: string) { return this.remove("workspaces", id); }

  private replaceMcpSelection<T extends { mcpServerId: string }>(
    table: "workspace_mcp_policies" | "session_mcp_overrides", owner: "workspace_id" | "session_id", id: string, items: T[],
  ): T[] {
    this.db.prepare(`DELETE FROM ${table} WHERE ${owner} = ?`).run(id);
    const insert = this.db.prepare(`INSERT INTO ${table} (${owner}, mcp_server_id, data) VALUES (?, ?, ?)`);
    for (const item of items) insert.run(id, item.mcpServerId, JSON.stringify(item));
    return items;
  }

  listWorkspaceMcpPolicies(id: string) {
    return this.all<WorkspaceMcpPolicy>("workspace_mcp_policies", { column: "workspace_id", id });
  }
  setWorkspaceMcpPolicies(id: string, policies: WorkspaceMcpPolicy[]) {
    return this.transaction(() => this.replaceMcpSelection("workspace_mcp_policies", "workspace_id", id, policies));
  }
  listSessionMcpOverrides(id: string) {
    return this.all<SessionMcpOverride>("session_mcp_overrides", { column: "session_id", id });
  }
  setSessionMcpOverrides(id: string, overrides: SessionMcpOverride[]) {
    return this.transaction(() => this.replaceMcpSelection("session_mcp_overrides", "session_id", id, overrides));
  }

  listSessions(workspaceId?: string) {
    return this.all<Session>("sessions", workspaceId === undefined ? undefined : { column: "workspace_id", id: workspaceId });
  }
  getSession(id: string) { return this.get<Session>("sessions", id); }
  saveSession(session: Session, state?: SessionState) {
    return this.put("sessions", session, {
      workspace_id: session.workspaceId, model_connection_id: session.modelConnectionId,
      ...(state === undefined ? {} : { state: JSON.stringify(state) }),
    });
  }
  saveForkedSession(
    session: Session,
    overrides: SessionMcpOverride[],
    recap?: SessionMessage,
    contextProvider?: ProviderIdentity,
  ): Session {
    return this.transaction(() => {
      const state: SessionState | undefined = recap
        ? { inheritedContext: recap.content, ...(contextProvider ? { contextProvider } : {}) }
        : undefined;
      this.saveSession(session, state);
      this.replaceMcpSelection("session_mcp_overrides", "session_id", session.id, overrides);
      if (recap) this.saveMessage(recap);
      return session;
    });
  }
  getSessionState(id: string): SessionState {
    const row = this.db.prepare("SELECT state FROM sessions WHERE id = ?").get(id);
    return row ? JSON.parse(String(row.state)) as SessionState : {};
  }
  setSessionState(id: string, state: SessionState): void {
    this.db.prepare("UPDATE sessions SET state = ? WHERE id = ?").run(JSON.stringify(state), id);
  }
  deleteSession(id: string) { return this.remove("sessions", id); }

  listMessages(sessionId?: string) {
    return this.all<SessionMessage>("messages", sessionId === undefined ? undefined : { column: "session_id", id: sessionId });
  }
  listRecentMessages(sessionId: string, limit: number): SessionMessage[] {
    return this.db.prepare("SELECT data FROM messages WHERE session_id = ? ORDER BY rowid DESC LIMIT ?")
      .all(sessionId, limit).reverse().map(row => JSON.parse(String(row.data)) as SessionMessage);
  }
  hasMessages(sessionId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM messages WHERE session_id = ? LIMIT 1").get(sessionId);
  }
  getMessage(id: string) { return this.get<SessionMessage>("messages", id); }
  saveMessage(message: SessionMessage) { return this.put("messages", message, { session_id: message.sessionId }); }
  deleteMessage(id: string) { return this.remove("messages", id); }

  listApprovals(sessionId?: string) {
    return this.all<ApprovalRequest>("approvals", sessionId === undefined ? undefined : { column: "session_id", id: sessionId });
  }
  getApproval(id: string) { return this.get<ApprovalRequest>("approvals", id); }
  saveApproval(approval: ApprovalRequest) { return this.put("approvals", approval, { session_id: approval.sessionId }); }
  deleteApproval(id: string) { return this.remove("approvals", id); }

  recoverInterruptedStateOnStartup(): void {
    this.transaction(() => {
      const now = new Date().toISOString();
      const interrupted = new Set<string>();
      for (const message of this.listMessages()) {
        const toolCalls = interruptTools(message);
        if (message.status !== "streaming" && !toolCalls.some((tool, i) => tool !== message.toolCalls[i])) continue;
        interrupted.add(message.sessionId);
        this.saveMessage({ ...message, toolCalls, status: message.status === "streaming" ? "interrupted" : message.status, updatedAt: now });
      }
      for (const approval of this.listApprovals()) {
        if (approval.status !== "pending") continue;
        interrupted.add(approval.sessionId);
        this.saveApproval({ ...approval, status: "expired", resolvedAt: now });
      }
      for (const session of this.listSessions()) {
        const wasInterrupted = interrupted.has(session.id) || session.status === "running" || session.status === "waiting_approval";
        if (!wasInterrupted && !session.runtime.processActive && session.runtime.pid === null) continue;
        this.saveSession({
          ...session,
          ...(wasInterrupted ? { status: "idle", interruptedOnRestart: true, nativeSessionId: null } as const : {}),
          runtime: { ...session.runtime, processActive: false, pid: null, activeMcpServerIds: [] },
          updatedAt: now,
        });
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.db.close();
    this.closed = true;
  }
}
