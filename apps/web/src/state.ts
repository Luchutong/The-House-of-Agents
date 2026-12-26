import { createContext, useContext, type MouseEvent } from "react";
import type {
  AgentType,
  BootstrapSnapshot,
  DiscoveredSkill,
  McpServiceRuntime,
  MessageTimelineSegment,
  ReloadWorkspaceSkillsResponse,
  ServerEvent,
  Session,
  SessionDetailResponse,
  SessionMcpOverride,
  SessionMessage,
  Workspace,
  WorkspaceMcpPolicy,
} from "@hoa/contracts";
import type { ContextMenuEntry } from "./components/ui/ContextMenu";

import type { AppearanceSettings } from "./config/appearance";
import type { NotificationMode } from "./lib/notifications";

export type SettingsTab = "models" | "mcp" | "appearance" | "environment";
export type RightTab = "files" | "terminal" | "mcp" | "sidechat" | "runtime";
export type Selection = { workspaceId: string; sessionId?: string };

export const agentName = (agent: AgentType) => (agent === "codex" ? "Codex" : "Claude Code");
export const protocolLabel = {
  "anthropic-messages": "Anthropic Messages",
  "openai-responses": "OpenAI Responses",
  "openai-chat-completions": "OpenAI Chat Completions",
};
export const reasoningLabel: Record<string, string> = {
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
};
export const approvalModeLabel = {
  auto: "跳过权限",
  "auto-edits": "自动编辑",
  manual: "逐项审批",
} as const;
export const statusLabel = {
  idle: "空闲",
  running: "运行中",
  waiting_approval: "等待确认",
  completed_unread: "已完成未读",
  error: "异常",
};

export function upsert<T extends { id: string }>(items: T[], item: T) {
  return items.some(i => i.id === item.id) ? items.map(i => (i.id === item.id ? item : i)) : [...items, item];
}

function upsertMcpService(items: McpServiceRuntime[], item: McpServiceRuntime): McpServiceRuntime[] {
  return items.some(s => s.mcpServerId === item.mcpServerId)
    ? items.map(s => (s.mcpServerId === item.mcpServerId ? item : s))
    : [...items, item];
}

export function applyEvent(data: BootstrapSnapshot, event: ServerEvent): BootstrapSnapshot {
  switch (event.type) {
    case "workspace.updated":
      return { ...data, workspaces: upsert(data.workspaces, event.workspace) };
    case "workspace.closed":
      return {
        ...data,
        workspaces: data.workspaces.map(w => (w.id === event.workspaceId ? { ...w, isOpen: false } : w)),
        terminals: data.terminals.filter(t => t.workspaceId !== event.workspaceId),
      };
    case "session.updated":
      return { ...data, sessions: upsert(data.sessions, event.session) };
    case "session.active_turn_count":
      return { ...data, activeTurnCount: event.count };
    case "session.token_usage":
      return {
        ...data,
        sessions: data.sessions.map(s => (s.id === event.sessionId ? { ...s, tokenUsage: event.usage } : s)),
      };
    case "approval.created":
    case "approval.updated":
      return {
        ...data,
        pendingApprovals:
          event.approval.status === "pending"
            ? upsert(data.pendingApprovals, event.approval)
            : data.pendingApprovals.filter(a => a.id !== event.approval.id),
      };
    case "terminal.created":
      return { ...data, terminals: upsert(data.terminals, event.terminal) };
    case "terminal.exited":
      return { ...data, terminals: data.terminals.filter(t => t.id !== event.terminalId) };
    case "mcp.service.updated":
      return { ...data, mcpServices: upsertMcpService(data.mcpServices, event.service) };
    case "mcp.service.log": {
      const existing = data.mcpServices.find(s => s.mcpServerId === event.mcpServerId);
      if (!existing) return data;
      const nextLogs = [...existing.recentLogs, event.line].slice(-200);
      return {
        ...data,
        mcpServices: upsertMcpService(data.mcpServices, { ...existing, recentLogs: nextLogs }),
      };
    }
    case "agent.maintenance.updated": {
      const agents = data.environment.agents.some(a => a.agentType === event.agent.agentType)
        ? data.environment.agents.map(a => (a.agentType === event.agent.agentType ? event.agent : a))
        : [...data.environment.agents, event.agent];
      return {
        ...data,
        environment: { ...data.environment, agents },
      };
    }
    default:
      return data;
  }
}

function appendTextSegment(
  message: SessionMessage,
  event: Extract<ServerEvent, { type: "session.message.delta" }>,
): MessageTimelineSegment[] | undefined {
  if (!event.segmentId && !message.segments) return message.segments;
  const nowIso = new Date().toISOString();
  const segments = [...(message.segments ?? [])];
  if (event.segmentId) {
    const idx = segments.findIndex(seg => seg.id === event.segmentId && seg.kind === "text");
    if (idx >= 0) {
      const prev = segments[idx] as Extract<MessageTimelineSegment, { kind: "text" }>;
      segments[idx] = { ...prev, text: prev.text + event.delta, updatedAt: nowIso };
      return segments;
    }
    segments.push({
      id: event.segmentId,
      kind: "text",
      text: event.delta,
      ...(event.itemId ? { itemId: event.itemId } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return segments;
  }
  const last = segments.at(-1);
  if (last?.kind === "text" && (event.itemId === undefined ? last.itemId === undefined : last.itemId === event.itemId)) {
    segments[segments.length - 1] = { ...last, text: last.text + event.delta, updatedAt: nowIso };
  } else {
    segments.push({
      id: `text-${segments.length}`,
      kind: "text",
      text: event.delta,
      ...(event.itemId ? { itemId: event.itemId } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }
  return segments;
}

function appendThinkingSegment(
  message: SessionMessage,
  event: Extract<ServerEvent, { type: "session.message.thinking_delta" }>,
): MessageTimelineSegment[] | undefined {
  if (!event.segmentId && !message.segments) return message.segments;
  const nowIso = new Date().toISOString();
  const segments = [...(message.segments ?? [])];
  const segmentPiece = event.segmentDelta ?? event.delta;
  if (event.segmentId) {
    const idx = segments.findIndex(seg => seg.id === event.segmentId && seg.kind === "thinking");
    if (idx >= 0) {
      const prev = segments[idx] as Extract<MessageTimelineSegment, { kind: "thinking" }>;
      const offset = event.segmentOffset ?? prev.text.length;
      segments[idx] = { ...prev, text: prev.text.slice(0, offset) + segmentPiece, updatedAt: nowIso };
      return segments;
    }
    segments.push({
      id: event.segmentId,
      kind: "thinking",
      text: segmentPiece,
      ...(event.itemId ? { itemId: event.itemId } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return segments;
  }
  return segments;
}

function upsertToolSegment(
  message: SessionMessage,
  toolCallId: string,
  startedAt?: string,
): MessageTimelineSegment[] | undefined {
  if (!message.segments) return message.segments;
  if (message.segments.some(seg => seg.kind === "tool" && seg.toolCallId === toolCallId)) {
    return message.segments;
  }
  return [
    ...message.segments,
    {
      id: `tool:${toolCallId}`,
      kind: "tool",
      toolCallId,
      createdAt: startedAt ?? new Date().toISOString(),
    },
  ];
}

export function applyDetail(d: SessionDetailResponse, event: ServerEvent): SessionDetailResponse {
  if (event.type === "session.updated") {
    return event.session.id === d.session.id ? { ...d, session: event.session } : d;
  }
  if (!("sessionId" in event) || event.sessionId !== d.session.id) return d;
  switch (event.type) {
    case "session.message.created":
      return d.messages.some(message => message.id === event.message.id)
        ? d
        : { ...d, messages: [...d.messages, event.message] };
    case "session.message.completed":
      return { ...d, messages: upsert(d.messages, event.message) };
    case "session.message.delta":
      return {
        ...d,
        messages: d.messages.map(m =>
          m.id === event.messageId && m.status === "streaming"
            ? {
                ...m,
                content: m.content + (event.separator ?? "") + event.delta,
                segments: appendTextSegment(m, event),
              }
            : m,
        ),
      };
    case "session.message.thinking_delta":
      return {
        ...d,
        messages: d.messages.map(m =>
          m.id === event.messageId && m.status === "streaming"
            ? {
                ...m,
                thinking: (m.thinking ?? "").slice(0, event.offset) + event.delta,
                segments: appendThinkingSegment(m, event),
              }
            : m,
        ),
      };
    case "session.activity":
      return { ...d, activity: event.activity };
    case "session.tool_call.updated":
      return {
        ...d,
        messages: d.messages.map(m =>
          m.id === event.messageId
            ? {
                ...m,
                toolCalls: upsert(m.toolCalls, event.toolCall),
                segments: upsertToolSegment(m, event.toolCall.id, event.toolCall.startedAt),
              }
            : m,
        ),
      };
    case "session.mcp.report":
      return { ...d, mcpReport: event.report };
    case "session.queue.updated":
      return { ...d, queuedMessages: event.queuedMessages };
    default:
      return d;
  }
}

export function reconcileDetail(snapshot: SessionDetailResponse, events: ServerEvent[]) {
  // Replay buffered events in strict chronological order so interleaved text/tool/thinking
  // segments preserve their exact arrival sequence while deduplicating any text prefix
  // already captured in `snapshot`.
  const snapshotContentByMsg = new Map(snapshot.messages.map(m => [m.id, m.content]));
  const snapshotSegmentTextByMsg = new Map(
    snapshot.messages.map(m => [
      m.id,
      new Map(
        (m.segments ?? [])
          .filter((s): s is Extract<MessageTimelineSegment, { kind: "text" }> => s.kind === "text")
          .map(s => [s.id, s.text]),
      ),
    ]),
  );
  const seenContentByMsg = new Map<string, string>();
  const seenSegmentByMsg = new Map<string, Map<string, string>>();

  let detail = snapshot;
  for (const event of events) {
    if (event.type !== "session.message.delta" || event.sessionId !== snapshot.session.id) {
      detail = applyDetail(detail, event);
      continue;
    }

    const msgId = event.messageId;
    const baseContent = snapshotContentByMsg.get(msgId) ?? "";
    const prevSeenContent = seenContentByMsg.get(msgId) ?? "";
    const rawPiece = (event.separator ?? "") + event.delta;
    const nextSeenContent = prevSeenContent + rawPiece;
    seenContentByMsg.set(msgId, nextSeenContent);

    // Determine how much of `rawPiece` extends beyond `baseContent`
    let contentDeltaToAdd = rawPiece;
    if (baseContent.length > 0) {
      let overlap = Math.min(baseContent.length, nextSeenContent.length);
      while (overlap > 0 && !baseContent.endsWith(nextSeenContent.slice(0, overlap))) overlap--;
      const alreadyApplied = Math.max(0, overlap - prevSeenContent.length);
      contentDeltaToAdd = rawPiece.slice(alreadyApplied);
    }

    let segmentDeltaToAdd = event.delta;
    if (event.segmentId) {
      const baseSegText = snapshotSegmentTextByMsg.get(msgId)?.get(event.segmentId) ?? "";
      const seenMap = seenSegmentByMsg.get(msgId) ?? new Map<string, string>();
      const prevSeenSeg = seenMap.get(event.segmentId) ?? "";
      const nextSeenSeg = prevSeenSeg + event.delta;
      seenMap.set(event.segmentId, nextSeenSeg);
      seenSegmentByMsg.set(msgId, seenMap);
      if (baseSegText.length > 0) {
        let overlap = Math.min(baseSegText.length, nextSeenSeg.length);
        while (overlap > 0 && !baseSegText.endsWith(nextSeenSeg.slice(0, overlap))) overlap--;
        const alreadyApplied = Math.max(0, overlap - prevSeenSeg.length);
        segmentDeltaToAdd = event.delta.slice(alreadyApplied);
      }
    }

    detail = {
      ...detail,
      messages: detail.messages.map(m => {
        if (m.id !== msgId || m.status !== "streaming") return m;
        const nextSegments =
          segmentDeltaToAdd.length > 0
            ? appendTextSegment(m, { ...event, delta: segmentDeltaToAdd })
            : m.segments;
        return {
          ...m,
          content: m.content + contentDeltaToAdd,
          segments: nextSegments,
        };
      }),
    };
  }
  return detail;
}

export interface Workbench {
  data: BootstrapSnapshot;
  online: boolean;
  theme: "dark" | "light";
  appearance: AppearanceSettings;
  updateAppearance: (patch: Partial<AppearanceSettings>) => void;
  notificationMode: NotificationMode;
  updateNotificationMode: (mode: NotificationMode) => void;
  persistDrafts: boolean;
  updateDraftPersistence: (enabled: boolean) => void;
  drafts: Map<string, string>;
  draftRevisions: ReadonlyMap<string, number>;
  setSessionDraft: (sessionId: string, value: string) => void;
  workspace?: Workspace;
  session?: Session;
  detail?: SessionDetailResponse;
  policies?: WorkspaceMcpPolicy[];
  skills: DiscoveredSkill[];
  reloadingSkills: boolean;
  reloadSkills: () => Promise<ReloadWorkspaceSkillsResponse | null>;
  rightOpen: boolean;
  rightTab: RightTab;
  openRightPanel: (tab?: RightTab) => void;
  openFile: (path: string, options?: { line?: number; endLine?: number }) => Promise<void>;
  revealInExplorer: (path: string, options?: { openDirectory?: boolean }) => Promise<void>;
  openPathInOs: (path: string) => Promise<void>;
  sideChatSessionId: string | null;
  sideChatDetail?: SessionDetailResponse;
  selectSideChat: (sessionId: string | null) => void;
  openSideChat: (initialQuestion?: string, fromSessionId?: string) => Promise<boolean>;
  reloadSideChat: (expectedSessionId?: string) => void;
  openContextMenu: (event: MouseEvent, items: ContextMenuEntry[]) => void;
  insertIntoComposer: (snippet: string) => void;
  registerComposerInserter: (fn: ((snippet: string) => void) | null) => void;
  runInTerminal: (command: string) => Promise<void>;
  select: (selection: Selection) => void;
  settings: (tab: SettingsTab) => void;
  createWorkspace: (groupId?: string) => void;
  createSession: (workspace: Workspace) => Promise<void>;
  refresh: () => Promise<void>;
  reloadDetails: (expectedSessionId?: string) => void;
  setPolicies: (workspaceId: string, policies: WorkspaceMcpPolicy[]) => void;
  setOverrides: (sessionId: string, overrides: SessionMcpOverride[]) => void;
  reconnectBackend: () => void;
  error: string;
  clearError: () => void;
  dispatch: (event: ServerEvent) => void;
  report: (error: unknown) => void;
  confirm: (title: string, body: string, action: string, danger?: boolean) => Promise<boolean>;
}

export const WorkbenchContext = createContext<Workbench | null>(null);
export const useWorkbench = () => useContext(WorkbenchContext)!;
