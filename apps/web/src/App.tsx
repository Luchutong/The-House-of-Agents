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
import { ConversationPane } from "./components/ConversationPane";
import { CreateWorkspaceModal } from "./components/CreateWorkspaceModal";
import { RightPanel } from "./components/RightPanel";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { ContextMenuHost, type ContextMenuEntry, type ContextMenuState } from "./components/ui/ContextMenu";
import { Button, ModalShell } from "./components/ui/primitives";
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
  const [error, setError] = useState("");
  const [backendEpoch, setBackendEpoch] = useState(0);

  // Layout chrome state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightTab, setRightTab] = useState<RightTab>("files");
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const [settingsState, setSettingsState] = useState<{ open: boolean; tab: SettingsTab }>({
    open: false,
    tab: "models",
  });
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const saved = localStorage.getItem("hoa-theme");
    return saved === "light" ? "light" : "dark";
  });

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

  const draftsRef = useRef(new Map<string, string>());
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

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("hoa-theme", theme);
  }, [theme]);

  const report = useCallback((err: unknown) => {
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const snap = await api.bootstrap();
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
      report(err);
    }
  }, [report]);

  const loadSessionDetail = useCallback(
    (sessionId: string | undefined) => {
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
          if (detailSessionIdRef.current !== sessionId) return;
          detailLoadingRef.current = false;
          const queued = bufferedEventsRef.current;
          bufferedEventsRef.current = [];
          setDetail(reconcileDetail(res, queued));
          if (res.session.hasUnread) {
            void api.updateSession(sessionId, { hasUnread: false }).catch(() => undefined);
          }
        })
        .catch(err => {
          if (detailSessionIdRef.current === sessionId) {
            detailLoadingRef.current = false;
            bufferedEventsRef.current = [];
          }
          report(err);
        });
    },
    [report],
  );

  const loadSideChatDetail = useCallback(
    (sessionId: string | null) => {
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
          if (sideDetailSessionIdRef.current !== sessionId) return;
          sideDetailLoadingRef.current = false;
          const queued = sideBufferedEventsRef.current;
          sideBufferedEventsRef.current = [];
          setSideChatDetail(reconcileDetail(res, queued));
        })
        .catch(err => {
          if (sideDetailSessionIdRef.current === sessionId) {
            sideDetailLoadingRef.current = false;
            sideBufferedEventsRef.current = [];
          }
          report(err);
        });
    },
    [report],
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
      void api
        .skills(workspaceId)
        .then(res => {
          if (activeWorkspaceIdRef.current === workspaceId) setSkills(res.skills);
        })
        .catch(() => {
          if (activeWorkspaceIdRef.current === workspaceId) setSkills([]);
        });
    },
    [report],
  );

  // Initial bootstrap + WebSocket connection
  useEffect(() => {
    void refresh();
    const disconnect = api.connect(
      event => {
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
      isOnline => setOnline(isOnline),
    );
    return disconnect;
  }, [refresh, backendEpoch]);

  useEffect(() => {
    loadSessionDetail(selection?.sessionId);
  }, [selection?.sessionId, loadSessionDetail]);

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
    if (tab) setRightTab(tab);
  }, []);

  // Global keyboard shortcuts (Ctrl+K Settings, Ctrl+` Right-Panel Terminal, Ctrl+B Sidebar)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSettingsState(prev => ({ open: !prev.open, tab: prev.tab }));
      } else if (e.key === "`") {
        e.preventDefault();
        if (terminalOpen) {
          setTerminalOpen(false);
        } else if (rightOpen && rightTab === "terminal") {
          setRightOpen(false);
        } else {
          setTerminalOpen(false);
          setRightOpen(true);
          setRightTab("terminal");
        }
      } else if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen(v => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rightOpen, rightTab, terminalOpen]);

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
        setRightOpen(true);
        setRightTab("sidechat");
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
      setTerminalOpen(false);
      setRightOpen(true);
      setRightTab("terminal");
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
        drafts: draftsRef.current,
        workspace,
        session,
        detail,
        policies,
        skills,
        rightOpen,
        rightTab,
        openRightPanel,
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
          onToggleRight={() => setRightOpen(v => !v)}
          terminalOpen={(rightOpen && rightTab === "terminal") || terminalOpen}
          onToggleTerminal={() => {
            if (terminalOpen) {
              setTerminalOpen(false);
            } else if (rightOpen && rightTab === "terminal") {
              setRightOpen(false);
            } else {
              setTerminalOpen(false);
              setRightOpen(true);
              setRightTab("terminal");
            }
          }}
          onOpenApprovals={() => setApprovalsOpen(true)}
          theme={theme}
          onToggleTheme={() => setTheme(t => (t === "dark" ? "light" : "dark"))}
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
              <ConversationPane />
              {rightOpen && (
                <RightPanel
                  tab={rightTab}
                  onTabChange={nextTab => {
                    if (nextTab === "terminal") setTerminalOpen(false);
                    setRightTab(nextTab);
                  }}
                  onDockTerminalBottom={() => {
                    setTerminalOpen(true);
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
