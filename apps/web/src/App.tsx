import { lazy, Suspense, useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { AlertTriangle, X } from "lucide-react";
import type {
  BootstrapSnapshot,
  DiscoveredSkill,
  ServerEvent,
  SessionDetailResponse,
  SessionMcpOverride,
  Workspace,
  WorkspaceMcpPolicy,
} from "@hoa/contracts";
import { api } from "./api/client";
import { ApprovalDrawer } from "./components/ApprovalDrawer";
import { CommandPalette } from "./components/CommandPalette";
import { ConversationPane } from "./components/ConversationPane";
import { CreateWorkspaceModal } from "./components/CreateWorkspaceModal";
import { RightPanel } from "./components/RightPanel";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { ContextMenuHost, type ContextMenuEntry, type ContextMenuState } from "./components/ui/ContextMenu";
import { Button, ModalShell } from "./components/ui/primitives";
import {
  applyAppearanceToDocument,
  loadAppearanceSettings,
  resolveAppearanceMode,
  saveAppearanceSettings,
  type AppearanceSettings,
} from "./config/appearance";
import { loadDraftPersistence, loadPersistedDrafts, saveDraftPersistence, savePersistedDrafts } from "./lib/draftStash";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  loadNotificationMode,
  playNotificationCue,
  saveNotificationMode,
  showSessionDesktopNotification,
  unlockNotificationAudio,
  updateNotificationBadge,
  type NotificationMode,
} from "./lib/notifications";
import {
  applyDetail,
  applyEvent,
  reconcileDetail,
  WorkbenchContext,
  type RightTab,
  type Selection,
  type SettingsTab,
} from "./state";

const TerminalPanel = lazy(() =>
  import("./components/TerminalPanel").then(m => ({ default: m.TerminalPanel })),
);

const emptySnapshot: BootstrapSnapshot = {
  environment: {
    platform: "linux",
    arch: "x64",
    isWsl: false,
    wslDistroName: null,
    nodeVersion: "",
    hoaHome: "",
    agents: [],
    onlineFeaturesDisabled: true,
    checkedAt: "",
  },
  groups: [],
  workspaces: [],
  sessions: [],
  modelConnections: [],
  mcpServers: [],
  mcpServices: [],
  pendingApprovals: [],
  terminals: [],
};

export function App() {
  const [data, setData] = useState<BootstrapSnapshot>(emptySnapshot);
  const [online, setOnline] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [detail, setDetail] = useState<SessionDetailResponse | undefined>();
  const [policies, setPoliciesState] = useState<WorkspaceMcpPolicy[] | undefined>();
  const [skills, setSkills] = useState<DiscoveredSkill[]>([]);
  const [reloadingSkills, setReloadingSkills] = useState(false);
  const lastSkillsScanRef = useRef(0);
  const [error, setError] = useState("");
  const [backendEpoch, setBackendEpoch] = useState(0);

  // Layout chrome state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightMaximized, setRightMaximized] = useState(false);
  const [rightTab, setRightTab] = useState<RightTab>("files");
  const [rightTabNonce, setRightTabNonce] = useState(0);
  const [rightActiveSurfaceId, setRightActiveSurfaceId] = useState<string | null>("files");
  const [fileOpenRequest, setFileOpenRequest] = useState<{
    path: string;
    line?: number;
    endLine?: number;
    nonce: number;
  } | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [settingsState, setSettingsState] = useState<{ open: boolean; tab: SettingsTab }>({
    open: false,
    tab: "models",
  });
  const [appearance, setAppearance] = useState<AppearanceSettings>(() => loadAppearanceSettings());
  const [theme, setTheme] = useState<"dark" | "light">(() => resolveAppearanceMode(loadAppearanceSettings().mode));
  const [notificationMode, setNotificationMode] = useState<NotificationMode>(() => loadNotificationMode());

  const updateAppearance = useCallback((patch: Partial<AppearanceSettings>) => {
    setAppearance(prev => {
      const next = { ...prev, ...patch };
      saveAppearanceSettings(next);
      return next;
    });
  }, []);

  const updateNotificationMode = useCallback((mode: NotificationMode) => {
    setNotificationMode(mode);
    saveNotificationMode(mode);
  }, []);

  // Concurrent Side Chat (/btw) state
  const [sideChatSessionId, setSideChatSessionId] = useState<string | null>(null);
  const [sideChatDetail, setSideChatDetail] = useState<SessionDetailResponse | undefined>();

  // Global right-click context menu
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Create Workspace dialog state
  const [createWsModal, setCreateWsModal] = useState<{ open: boolean; groupId?: string }>({ open: false });

  // Generic confirmation dialog
  const [confirmState, setConfirmState] = useState<{
    title: string;
    body: string;
    action: string;
    danger?: boolean;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const [persistDrafts, setPersistDrafts] = useState(loadDraftPersistence);
  const [drafts] = useState(() => persistDrafts ? loadPersistedDrafts() : new Map<string, string>());
  const persistDraftsRef = useRef(persistDrafts);
  const [draftRevisions] = useState(() => new Map<string, number>());
  const bootstrapEventsRef = useRef<ServerEvent[] | null>(null);
  const detailRequestRef = useRef(0);
  const sideDetailRequestRef = useRef(0);
  const draftSaveTimerRef = useRef<number | undefined>(undefined);
  const bufferedEventsRef = useRef<ServerEvent[]>([]);
  const detailSessionIdRef = useRef<string | undefined>(undefined);
  const detailLoadingRef = useRef(false);
  const sideBufferedEventsRef = useRef<ServerEvent[]>([]);
  const sideDetailSessionIdRef = useRef<string | null>(null);
  const sideDetailLoadingRef = useRef(false);
  const activeWorkspaceIdRef = useRef<string | undefined>(undefined);
  const composerInserterRef = useRef<((snippet: string) => void) | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;
  const notificationModeRef = useRef(notificationMode);
  notificationModeRef.current = notificationMode;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const setSessionDraft = useCallback((sessionId: string, value: string) => {
    draftRevisions.set(sessionId, (draftRevisions.get(sessionId) ?? 0) + 1);
    if (value) drafts.set(sessionId, value);
    else drafts.delete(sessionId);
    if (!persistDraftsRef.current) return;
    window.clearTimeout(draftSaveTimerRef.current);
    draftSaveTimerRef.current = window.setTimeout(() => {
      draftSaveTimerRef.current = undefined;
      savePersistedDrafts(drafts);
    }, 250);
  }, [drafts, draftRevisions]);

  const updateDraftPersistence = useCallback((enabled: boolean) => {
    if (!saveDraftPersistence(enabled)) {
      setError("无法保存草稿设置");
      return;
    }
    persistDraftsRef.current = enabled;
    setPersistDrafts(enabled);
    window.clearTimeout(draftSaveTimerRef.current);
    draftSaveTimerRef.current = undefined;
    if (enabled) savePersistedDrafts(drafts);
  }, [drafts]);

  useEffect(() => {
    const flush = () => {
      if (!persistDraftsRef.current || draftSaveTimerRef.current === undefined) return;
      window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = undefined;
      savePersistedDrafts(drafts);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [drafts]);

  // Unlock Web Audio on first user interaction for background notification cues
  useEffect(() => {
    const unlock = () => unlockNotificationAudio();
    window.addEventListener("pointerdown", unlock, { once: true, passive: true });
    window.addEventListener("keydown", unlock, { once: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);

    };
  }, []);

  // Sync taskbar/favicon notification badge and Electron active-running quit guard
  useEffect(() => {
    const unreadSessions = data.sessions.filter(s => s.hasUnread && !s.isSideChat).length;
    const pendingApprovals = data.pendingApprovals.length;
    updateNotificationBadge(hasDesktopNotifications(notificationMode) ? unreadSessions + pendingApprovals : 0);
    const runningCount = data.activeTurnCount ??
      data.sessions.filter(s => s.status === "running" || s.status === "waiting_approval").length;
    void window.hoaDesktop?.setActiveRunningCount?.(runningCount).catch(() => undefined);
  }, [data.sessions, data.pendingApprovals, data.activeTurnCount, notificationMode]);

  useEffect(() => {
    setTheme(applyAppearanceToDocument(appearance));
    if (appearance.mode !== "system" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onSystemChange = () => setTheme(applyAppearanceToDocument(appearance));
    mq.addEventListener("change", onSystemChange);
    return () => mq.removeEventListener("change", onSystemChange);
  }, [appearance]);

  const report = useCallback((err: unknown) => {
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  const refresh = useCallback(async () => {
    const events: ServerEvent[] = [];
    bootstrapEventsRef.current = events;
    try {
      const snapshot = await api.bootstrap();
      if (bootstrapEventsRef.current !== events) return;
      const snap = events.reduce(applyEvent, snapshot);
      setData(snap);
      setSelection(prev => {
        if (prev && snap.workspaces.some(w => w.id === prev.workspaceId)) {
          if (prev.sessionId && snap.sessions.some(s => s.id === prev.sessionId)) return prev;
          const fallback =
            snap.sessions.find(s => s.workspaceId === prev.workspaceId && !s.isSideChat) ??
            snap.sessions.find(s => s.workspaceId === prev.workspaceId);
          return { workspaceId: prev.workspaceId, sessionId: fallback?.id };
        }
        const firstWs = snap.workspaces.find(w => !w.archived);
        if (!firstWs) return null;
        const firstSess =
          snap.sessions.find(s => s.workspaceId === firstWs.id && !s.isSideChat) ??
          snap.sessions.find(s => s.workspaceId === firstWs.id);
        return { workspaceId: firstWs.id, sessionId: firstSess?.id };
      });
    } catch (err) {
      if (bootstrapEventsRef.current === events) report(err);
    } finally {
      if (bootstrapEventsRef.current === events) bootstrapEventsRef.current = null;
    }
  }, [report]);

  const loadSessionDetail = useCallback(
    (sessionId: string | undefined) => {
      const request = ++detailRequestRef.current;
      detailSessionIdRef.current = sessionId;
      bufferedEventsRef.current = [];
      if (!sessionId) {
        detailLoadingRef.current = false;
        setDetail(undefined);
        return;
      }
      detailLoadingRef.current = true;
      void api
        .getSession(sessionId)
        .then(res => {
          if (detailRequestRef.current !== request) return;
          detailLoadingRef.current = false;
          const queued = bufferedEventsRef.current;
          bufferedEventsRef.current = [];
          setDetail(reconcileDetail(res, queued));
          if (res.session.hasUnread) {
            void api.updateSession(sessionId, { hasUnread: false }).catch(() => undefined);
          }
        })
        .catch(err => {
          if (detailRequestRef.current !== request) return;
          detailLoadingRef.current = false;
          bufferedEventsRef.current = [];
          report(err);
        });
    },
    [report],
  );

  const loadSideChatDetail = useCallback(
    (sessionId: string | null) => {
      const request = ++sideDetailRequestRef.current;
      sideDetailSessionIdRef.current = sessionId;
      sideBufferedEventsRef.current = [];
      if (!sessionId) {
        sideDetailLoadingRef.current = false;
        setSideChatDetail(undefined);
        return;
      }
      sideDetailLoadingRef.current = true;
      void api
        .getSession(sessionId)
        .then(res => {
          if (sideDetailRequestRef.current !== request) return;
          sideDetailLoadingRef.current = false;
          const queued = sideBufferedEventsRef.current;
          sideBufferedEventsRef.current = [];
          setSideChatDetail(reconcileDetail(res, queued));
        })
        .catch(err => {
          if (sideDetailRequestRef.current !== request) return;
          sideDetailLoadingRef.current = false;
          sideBufferedEventsRef.current = [];
          report(err);
        });
    },
    [report],
  );

  const refreshWorkspaceSkills = useCallback(
    async (workspaceId: string | undefined, hotReload = false) => {
      if (!workspaceId) return null;
      lastSkillsScanRef.current = Date.now();
      if (hotReload) setReloadingSkills(true);
      try {
        if (hotReload) {
          const res = await api.reloadSkills(workspaceId);
          if (activeWorkspaceIdRef.current === workspaceId) setSkills(res.skills);
          return res;
        }
        const res = await api.skills(workspaceId);
        if (activeWorkspaceIdRef.current === workspaceId) setSkills(res.skills);
        return { ...res, reloadedSessions: 0, pendingSessions: 0 };
      } catch (err) {
        if (hotReload) report(err);
        return null;
      } finally {
        if (hotReload) setReloadingSkills(false);
      }
    },
    [report],
  );

  const reloadSkills = useCallback(
    () => refreshWorkspaceSkills(activeWorkspaceIdRef.current, true),
    [refreshWorkspaceSkills],
  );

  const loadWorkspacePolicies = useCallback(
    (workspaceId: string | undefined) => {
      activeWorkspaceIdRef.current = workspaceId;
      setPoliciesState(undefined);
      setSkills([]);
      if (!workspaceId) return;
      void api
        .getWorkspace(workspaceId)
        .then(res => {
          if (activeWorkspaceIdRef.current === workspaceId) setPoliciesState(res.mcpPolicies);
        })
        .catch(err => {
          if (activeWorkspaceIdRef.current === workspaceId) report(err);
        });
      void refreshWorkspaceSkills(workspaceId, false);
    },
    [report, refreshWorkspaceSkills],
  );

  // Initial bootstrap + WebSocket connection
  useEffect(() => {
    void refresh();
    const disconnect = api.connect(
      event => {
        const mode = notificationModeRef.current;
        if (mode !== "off") {
          const isUnfocused = typeof document !== "undefined" && (document.hidden || !document.hasFocus());
          if (event.type === "session.message.completed" &&
              (event.message.status === "completed" || event.message.status === "error")) {
            const finishedSession = dataRef.current.sessions.find(s => s.id === event.sessionId);
            const active = selectionRef.current?.sessionId === event.sessionId ||
              sideDetailSessionIdRef.current === event.sessionId;
            if (finishedSession && (isUnfocused || !active)) {
              const { id: sessionId, workspaceId, title } = finishedSession;
              const wsName = dataRef.current.workspaces.find(w => w.id === workspaceId)?.name ?? "工作区";
              const isError = event.message.status === "error";
              if (hasNotificationSound(mode)) playNotificationCue(isError ? "attention" : "completion");
              if (hasDesktopNotifications(mode)) {
                showSessionDesktopNotification({
                  title: isError ? `会话运行出错 · ${wsName}` : `会话已完成 · ${wsName}`,
                  body: title,
                  workspaceId,
                  sessionId,
                  onClick: () => setSelection({ workspaceId, sessionId }),
                });
              }
            }
          } else if (event.type === "approval.created") {
            const isActiveSession = selectionRef.current?.sessionId === event.approval.sessionId;
            if (isUnfocused || !isActiveSession) {
              if (hasNotificationSound(mode)) playNotificationCue("attention");
              if (hasDesktopNotifications(mode)) {
                showSessionDesktopNotification({
                  title: `等待人工审批 · ${event.approval.workspaceName}`,
                  body: `${event.approval.sessionTitle}：${event.approval.toolName}`,
                  workspaceId: event.approval.workspaceId,
                  sessionId: event.approval.sessionId,
                  onClick: () =>
                    setSelection({ workspaceId: event.approval.workspaceId, sessionId: event.approval.sessionId }),
                });
              }
            }
          }
        }
        if (event.type === "session.message.completed" && event.message.status === "completed") {
          const wid = activeWorkspaceIdRef.current;
          if (wid) void refreshWorkspaceSkills(wid, false);
        }
        bootstrapEventsRef.current?.push(event);
        setData(prev => applyEvent(prev, event));
        if (detailSessionIdRef.current) {
          if (detailLoadingRef.current) bufferedEventsRef.current.push(event);
          setDetail(prev => (prev ? applyDetail(prev, event) : prev));
        }
        if (sideDetailSessionIdRef.current) {
          if (sideDetailLoadingRef.current) sideBufferedEventsRef.current.push(event);
          setSideChatDetail(prev => (prev ? applyDetail(prev, event) : prev));
        }
      },
      isOnline => {
        setOnline(isOnline);
        if (isOnline) {
          void refresh();
          loadSessionDetail(selectionRef.current?.sessionId);
          loadSideChatDetail(sideDetailSessionIdRef.current);
        }
      },
    );
    return disconnect;
  }, [refresh, backendEpoch, loadSessionDetail, loadSideChatDetail]);

  useEffect(() => {
    loadSessionDetail(selection?.sessionId);
    // Re-scan skills when creating or switching sessions so newly installed skills show up immediately.
    const wid = selection?.workspaceId;
    if (wid && Date.now() - lastSkillsScanRef.current > 1000) {
      void refreshWorkspaceSkills(wid, false);
    }
  }, [selection?.sessionId, selection?.workspaceId, loadSessionDetail, refreshWorkspaceSkills]);

  useEffect(() => {
    const onFocus = () => {
      const wid = activeWorkspaceIdRef.current;
      if (wid && Date.now() - lastSkillsScanRef.current > 2000) {
        void refreshWorkspaceSkills(wid, false);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshWorkspaceSkills]);

  useEffect(() => {
    loadSideChatDetail(sideChatSessionId);
  }, [sideChatSessionId, loadSideChatDetail]);

  useEffect(() => {
    loadWorkspacePolicies(selection?.workspaceId);
  }, [selection?.workspaceId, loadWorkspacePolicies]);

  // Keep sideChatSessionId scoped to current workspace
  useEffect(() => {
    if (!selection?.workspaceId) {
      setSideChatSessionId(null);
      return;
    }
    const existing = data.sessions.find(s => s.id === sideChatSessionId && s.workspaceId === selection.workspaceId);
    if (!existing) {
      const sibling = data.sessions.find(
        s => s.workspaceId === selection.workspaceId && s.isSideChat && s.parentSessionId === selection.sessionId,
      );
      setSideChatSessionId(sibling?.id ?? null);
    }
  }, [selection?.workspaceId, selection?.sessionId, data.sessions, sideChatSessionId]);

  const openRightPanel = useCallback((tab?: RightTab) => {
    if (tab === "terminal") setTerminalOpen(false);
    setRightOpen(true);
    if (tab) {
      setRightTab(tab);
      setRightActiveSurfaceId(tab);
      setRightTabNonce(n => n + 1);
    }
  }, []);

  const openFile = useCallback(async (path: string, options?: { line?: number; endLine?: number }) => {
    setRightOpen(true);
    setFileOpenRequest(prev => ({
      path,
      ...(options?.line !== undefined ? { line: options.line } : {}),
      ...(options?.endLine !== undefined ? { endLine: options.endLine } : {}),
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }, []);

  const revealInExplorer = useCallback(
    async (path: string, options?: { openDirectory?: boolean }) => {
      try {
        if (window.hoaDesktop?.revealInExplorer) {
          await window.hoaDesktop.revealInExplorer({
            path,
            ...(options?.openDirectory ? { openDirectory: true } : {}),
          });
        } else {
          await api.revealFs({
            path,
            ...(options?.openDirectory ? { openDirectory: true } : {}),
          });
        }
      } catch (err) {
        report(err);
      }
    },
    [report],
  );

  const openPathInOs = useCallback(
    async (path: string) => {
      if (!window.hoaDesktop?.openPathInOs) return;
      try {
        await window.hoaDesktop.openPathInOs({ path });
      } catch (err) {
        report(err);
      }
    },
    [report],
  );

  // Global keyboard shortcuts (Ctrl+K Command Palette, Ctrl+, Settings, Ctrl+` Terminal, Ctrl+B Sidebar)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key.toLowerCase() === "q" && !e.shiftKey && window.hoaDesktop?.requestWindowClose) {
        if (e.target instanceof Element && e.target.closest(".xterm")) return;
        e.preventDefault();
        void window.hoaDesktop.requestWindowClose().catch(report);
      } else if (e.key.toLowerCase() === "k" && !e.shiftKey) {
        e.preventDefault();
        setCommandPaletteOpen(v => !v);
      } else if (e.key === "," && !e.shiftKey) {
        e.preventDefault();
        setSettingsState(prev => ({ open: !prev.open, tab: prev.tab }));
      } else if (e.key === "`") {
        e.preventDefault();
        if (terminalOpen) {
          setTerminalOpen(false);
        } else if (rightOpen && rightActiveSurfaceId === "terminal") {
          setRightOpen(false);
          setRightMaximized(false);
        } else {
          openRightPanel("terminal");
        }
      } else if (e.key.toLowerCase() === "b" && !e.shiftKey) {
        e.preventDefault();
        setSidebarOpen(v => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rightOpen, rightActiveSurfaceId, terminalOpen, openRightPanel, report]);

  const workspace = data.workspaces.find(w => w.id === selection?.workspaceId);
  const session = data.sessions.find(s => s.id === selection?.sessionId);

  const openCreateWorkspace = (groupId?: string) => {
    setCreateWsModal({ open: true, groupId });
  };

  const createSession = async (target: Workspace) => {
    try {
      const count = data.sessions.filter(s => s.workspaceId === target.id && !s.isSideChat).length;
      const created = await api.createSession({
        workspaceId: target.id,
        title: `会话 ${count + 1}`,
        agentType: target.defaultAgentType,
        modelConnectionId: target.defaultModelConnectionId,
      });
      await refresh();
      setSelection({ workspaceId: target.id, sessionId: created.id });
    } catch (err) {
      report(err);
    }
  };

  const openSideChat = useCallback(
    async (initialQuestion?: string, fromSessionId?: string): Promise<boolean> => {
      const sourceId = fromSessionId ?? selection?.sessionId;
      if (!sourceId) {
        report("请先选择一个主会话，再发起并发 /btw 侧边提问");
        return false;
      }
      const trimmed = initialQuestion?.trim();
      const titleSeed = trimmed ? `BTW: ${trimmed.slice(0, 26)}` : undefined;
      try {
        const res = await api.forkSession(sourceId, {
          isSideChat: true,
          ...(titleSeed ? { title: titleSeed } : {}),
          ...(trimmed ? { initialMessage: trimmed } : {}),
        });
        if ("conflict" in res) {
          report(res.message);
          return false;
        }
        await refresh();
        setSideChatSessionId(res.session.id);
        openRightPanel("sidechat");
        loadSideChatDetail(res.session.id);
        return true;
      } catch (err) {
        report(err);
        return false;
      }
    },
    [selection?.sessionId, refresh, loadSideChatDetail, report],
  );

  const openContextMenu = useCallback((event: ReactMouseEvent, items: ContextMenuEntry[]) => {
    if (items.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ x: event.clientX, y: event.clientY, items });
  }, []);

  const insertIntoComposer = useCallback((snippet: string) => {
    composerInserterRef.current?.(snippet);
  }, []);

  const registerComposerInserter = useCallback((fn: ((snippet: string) => void) | null) => {
    composerInserterRef.current = fn;
  }, []);

  const runInTerminal = useCallback(
    async (command: string) => {
      if (!workspace) return;
      openRightPanel("terminal");
      let term = dataRef.current.terminals.find(t => t.workspaceId === workspace.id && t.alive);
      if (!term) {
        try {
          term = await api.createTerminal(workspace.id, { title: "终端 1" });
          await refresh();
        } catch (err) {
          report(err);
          return;
        }
      }
      const targetId = term.id;
      window.setTimeout(() => {
        api.send({ type: "terminal.input", terminalId: targetId, data: `${command}\n` });
      }, 150);
    },
    [workspace, refresh, report],
  );

  const confirm = (title: string, body: string, action: string, danger?: boolean) =>
    new Promise<boolean>(resolve => {
      setConfirmState({ title, body, action, danger, resolve });
    });

  return (
    <WorkbenchContext.Provider
      value={{
        data,
        online,
        theme,
        appearance,
        updateAppearance,
        notificationMode,
        updateNotificationMode,
        persistDrafts,
        updateDraftPersistence,
        drafts,
        draftRevisions,
        setSessionDraft,
        workspace,
        session,
        detail,
        policies,
        skills,
        reloadingSkills,
        reloadSkills,
        rightOpen,
        rightTab,
        openRightPanel,
        openFile,
        revealInExplorer,
        openPathInOs,
        sideChatSessionId,
        sideChatDetail,
        selectSideChat: id => setSideChatSessionId(id),
        openSideChat,
        reloadSideChat: expectedId => {
          const targetId = sideDetailSessionIdRef.current;
          if (!targetId) return;
          if (expectedId && expectedId !== targetId) return;
          loadSideChatDetail(targetId);
        },
        openContextMenu,
        insertIntoComposer,
        registerComposerInserter,
        runInTerminal,
        select: next => setSelection(next),
        settings: tab => setSettingsState({ open: true, tab }),
        createWorkspace: openCreateWorkspace,
        createSession,
        refresh,
        reloadDetails: expectedId => {
          const targetId = detailSessionIdRef.current;
          if (!targetId) return;
          if (expectedId && expectedId !== targetId) return;
          loadSessionDetail(targetId);
        },
        setPolicies: (wid, next) => {
          if (activeWorkspaceIdRef.current === wid) setPoliciesState(next);
        },
        setOverrides: (sid, next: SessionMcpOverride[]) =>
          setDetail(prev => (prev && prev.session.id === sid ? { ...prev, mcpOverrides: next } : prev)),
        reconnectBackend: () => {
          if (api.refreshEnvironment()) setBackendEpoch(n => n + 1);
          void refresh();
        },
        error,
        clearError: () => setError(""),
        dispatch: event => setData(prev => applyEvent(prev, event)),
        report,
        confirm,
      }}
    >
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--canvas)] text-[var(--foreground)]">
        <TopBar
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen(v => !v)}
          rightOpen={rightOpen}
          onToggleRight={() => {
            setRightOpen(v => {
              if (v) setRightMaximized(false);
              return !v;
            });
          }}
          terminalOpen={(rightOpen && rightActiveSurfaceId === "terminal") || terminalOpen}
          onToggleTerminal={() => {
            if (terminalOpen) {
              setTerminalOpen(false);
            } else if (rightOpen && rightActiveSurfaceId === "terminal") {
              setRightOpen(false);
              setRightMaximized(false);
            } else {
              openRightPanel("terminal");
            }
          }}
          onOpenApprovals={() => setApprovalsOpen(true)}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          theme={theme}
          onToggleTheme={() => updateAppearance({ mode: theme === "dark" ? "light" : "dark" })}
        />

        {error && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-1.5 text-[12px] text-rose-300">
            <span className="flex items-center gap-2 truncate">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{error}</span>
            </span>
            <button type="button" onClick={() => setError("")} className="rounded p-0.5 hover:bg-rose-500/20">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {sidebarOpen && <Sidebar />}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div
                className={
                  rightOpen && rightMaximized
                    ? "hidden"
                    : "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                }
              >
                <ConversationPane />
              </div>
              {rightOpen && (
                <RightPanel
                  tab={rightTab}
                  tabNonce={rightTabNonce}
                  fileOpenRequest={fileOpenRequest}
                  onFileOpenHandled={nonce =>
                    setFileOpenRequest(prev => (prev && prev.nonce === nonce ? null : prev))
                  }
                  maximized={rightMaximized}
                  onToggleMaximize={() => setRightMaximized(v => !v)}
                  onClose={() => {
                    setRightMaximized(false);
                    setRightOpen(false);
                  }}
                  onTabChange={nextTab => {
                    if (nextTab === "terminal") setTerminalOpen(false);
                    setRightTab(nextTab);
                  }}
                  onActiveSurfaceChange={setRightActiveSurfaceId}
                  onDockTerminalBottom={() => {
                    setTerminalOpen(true);
                    setRightMaximized(false);
                    setRightTab("files");
                  }}
                />
              )}
            </div>
            {terminalOpen && (
              <Suspense
                fallback={
                  <div className="flex h-48 items-center justify-center border-t border-[var(--border)] bg-[var(--terminal-bg)] text-[12px] text-[var(--muted-foreground)]">
                    正在初始化终端…
                  </div>
                }
              >
                <TerminalPanel onClose={() => setTerminalOpen(false)} theme={theme} />
              </Suspense>
            )}
          </div>
        </div>

        <SettingsModal
          open={settingsState.open}
          tab={settingsState.tab}
          onTabChange={tab => setSettingsState({ open: true, tab })}
          onClose={() => setSettingsState(prev => ({ ...prev, open: false }))}
        />

        <CommandPalette
          open={commandPaletteOpen}
          onClose={() => setCommandPaletteOpen(false)}
          workspaces={data.workspaces}
          sessions={data.sessions}
          activeWorkspace={workspace}
          activeSession={session}
          theme={theme}
          onSelectSession={(workspaceId, sessionId) => setSelection({ workspaceId, sessionId })}
          onSelectWorkspace={workspaceId => {
            const firstSess =
              data.sessions.find(s => s.workspaceId === workspaceId && !s.isSideChat) ??
              data.sessions.find(s => s.workspaceId === workspaceId);
            setSelection({ workspaceId, sessionId: firstSess?.id });
          }}
          onCreateSession={ws => void createSession(ws)}
          onCreateWorkspace={() => openCreateWorkspace()}
          onOpenSettings={tab => setSettingsState({ open: true, tab })}
          onOpenRightPanel={tab => openRightPanel(tab)}
          onOpenSideChat={() => void openSideChat()}
          onToggleTheme={() => updateAppearance({ mode: theme === "dark" ? "light" : "dark" })}
          onCheckAgentUpdates={() => {
            setSettingsState({ open: true, tab: "environment" });
            void api.checkAgentUpdates({ force: true }).then(() => refresh()).catch(report);
          }}
        />

        <ApprovalDrawer open={approvalsOpen} onClose={() => setApprovalsOpen(false)} />

        <CreateWorkspaceModal
          open={createWsModal.open}
          groupId={createWsModal.groupId}
          onClose={() => setCreateWsModal({ open: false })}
          onCreated={(workspaceId, sessionId) => setSelection({ workspaceId, sessionId })}
        />

        <ContextMenuHost state={contextMenu} onClose={() => setContextMenu(null)} />

        {/* Generic Confirm Modal */}
        <ModalShell
          open={Boolean(confirmState)}
          onClose={() => {
            confirmState?.resolve(false);
            setConfirmState(null);
          }}
          title={confirmState?.title ?? ""}
          footer={
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  confirmState?.resolve(false);
                  setConfirmState(null);
                }}
              >
                取消
              </Button>
              <Button
                variant={confirmState?.danger ? "destructive" : "default"}
                size="sm"
                onClick={() => {
                  confirmState?.resolve(true);
                  setConfirmState(null);
                }}
              >
                {confirmState?.action ?? "确认"}
              </Button>
            </>
          }
        >
          <p className="text-[12.5px] leading-relaxed text-[var(--foreground)]/90">{confirmState?.body}</p>
        </ModalShell>
      </div>
    </WorkbenchContext.Provider>
  );
}
