import {
  Activity,
  ChevronLeft,
  Copy,
  FileCode,
  FileText,
  Folder,
  Network,
  PanelBottom,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  Split,
  Square,
  TerminalSquare,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type {
  McpServerDef,
  WorkspaceFileContentResponse,
  WorkspaceFileEntry,
  WorkspaceMcpPolicy,
} from "@hoa/contracts";
import { api } from "../api/client";
import { cn } from "../lib/cn";
import { agentName, useWorkbench, type RightTab } from "../state";
import { SideChatPanel } from "./SideChatPanel";
import { Badge, Button, CopyButton, Switch } from "./ui/primitives";

const TerminalViewport = lazy(() =>
  import("./TerminalPanel").then(m => ({ default: m.TerminalViewport })),
);

const shellSingleQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

export interface RightPanelProps {
  tab: RightTab;
  onTabChange: (tab: RightTab) => void;
  onDockTerminalBottom?: () => void;
}

export function RightPanel({ tab, onTabChange, onDockTerminalBottom }: RightPanelProps) {
  const {
    data,
    theme,
    workspace,
    session,
    detail,
    policies,
    sideChatSessionId,
    sideChatDetail,
    selectSideChat,
    openSideChat,
    reloadSideChat,
    select,
    openContextMenu,
    insertIntoComposer,
    runInTerminal,
    setPolicies,
    refresh,
    reloadDetails,
    report,
    settings,
    confirm,
  } = useWorkbench();

  // Resizable panel width (persisted in localStorage)
  const [width, setWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem("hoa-right-width"));
    return Number.isFinite(raw) && raw >= 280 && raw <= 780 ? raw : 360;
  });

  // Files state
  const [relPath, setRelPath] = useState("");
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [preview, setPreview] = useState<WorkspaceFileContentResponse | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);

  // Terminal tab state
  const [activeTermId, setActiveTermId] = useState<string | null>(null);

  // MCP state
  const [auditing, setAuditing] = useState(false);
  const [busyServiceId, setBusyServiceId] = useState<string | null>(null);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  useEffect(() => {
    localStorage.setItem("hoa-right-width", String(width));
  }, [width]);

  useEffect(() => {
    setRelPath("");
    setPreview(null);
    if (!workspace) {
      setEntries([]);
      return;
    }
    let cancelled = false;
    setLoadingFiles(true);
    void api
      .files(workspace.id, "")
      .then(res => {
        if (!cancelled) setEntries(res.entries);
      })
      .catch(err => {
        if (!cancelled) report(err);
      })
      .finally(() => {
        if (!cancelled) setLoadingFiles(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace?.id, report]);

  const workspaceTerminals = useMemo(
    () => data.terminals.filter(t => workspace && t.workspaceId === workspace.id && t.alive),
    [data.terminals, workspace],
  );
  const currentTermId = workspaceTerminals.some(t => t.id === activeTermId)
    ? activeTermId
    : workspaceTerminals[0]?.id ?? null;

  const sideSessions = useMemo(() => {
    if (!workspace) return [];
    const list = data.sessions.filter(
      s => s.workspaceId === workspace.id && (s.isSideChat || (session && s.parentSessionId === session.id)),
    );
    return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [data.sessions, workspace, session]);

  const mcpServiceById = useMemo(
    () => new Map(data.mcpServices.map(s => [s.mcpServerId, s])),
    [data.mcpServices],
  );

  const runningMcpCount = useMemo(
    () => data.mcpServices.filter(s => s.status === "running" || s.status === "starting").length,
    [data.mcpServices],
  );

  const startWidthResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(280, Math.min(780, startW + (startX - ev.clientX)));
      setWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const navigateDir = async (nextPath: string) => {
    if (!workspace) return;
    setLoadingFiles(true);
    setPreview(null);
    try {
      const res = await api.files(workspace.id, nextPath);
      setRelPath(res.relativePath);
      setEntries(res.entries);
    } catch (err) {
      report(err);
    } finally {
      setLoadingFiles(false);
    }
  };

  const openFile = async (relativePath: string) => {
    if (!workspace) return;
    try {
      const res = await api.fileContent(workspace.id, relativePath);
      setPreview(res);
    } catch (err) {
      report(err);
    }
  };

  const parentPath = relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/")) : "";

  const handleToggleWorkspaceMcp = async (mcpServerId: string, enabled: boolean) => {
    if (!workspace || policies === undefined) return;
    const next: WorkspaceMcpPolicy[] = [
      ...policies.filter(p => p.mcpServerId !== mcpServerId),
      { mcpServerId, allowed: enabled, enabledByDefault: enabled },
    ];
    try {
      const saved = await api.setPolicies(workspace.id, { policies: next });
      setPolicies(workspace.id, saved);
    } catch (err) {
      report(err);
    }
  };

  const handleAuditMcp = async () => {
    if (!session) return;
    setAuditing(true);
    try {
      await api.auditMcp(session.id);
      reloadDetails();
    } catch (err) {
      report(err);
    } finally {
      setAuditing(false);
    }
  };

  const handleServiceAction = async (srv: McpServerDef, action: "start" | "stop" | "restart") => {
    setBusyServiceId(srv.id);
    try {
      if (action === "start") await api.startMcpService(srv.id);
      else if (action === "stop") await api.stopMcpService(srv.id);
      else await api.restartMcpService(srv.id);
      await refresh();
    } catch (err) {
      report(err);
    } finally {
      setBusyServiceId(null);
    }
  };

  const handleCreateTerminal = async () => {
    if (!workspace) return;
    try {
      const created = await api.createTerminal(workspace.id, {
        title: `终端 ${workspaceTerminals.length + 1}`,
      });
      setActiveTermId(created.id);
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const handleKillTerminal = async (terminalId: string) => {
    if (!workspace) return;
    try {
      await api.deleteTerminal(workspace.id, terminalId);
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const copyText = (text: string) => {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  };

  const openFileEntryContextMenu = (e: React.MouseEvent, entry: WorkspaceFileEntry) => {
    if (!workspace) return;
    const absPath = `${workspace.rootPath.replace(/\/$/, "")}/${entry.relativePath}`;
    openContextMenu(e, [
      {
        id: "open",
        label: entry.isDirectory ? "进入目录" : "预览文件内容",
        icon: entry.isDirectory ? Folder : FileText,
        onSelect: () => {
          if (entry.isDirectory) void navigateDir(entry.relativePath);
          else void openFile(entry.relativePath);
        },
      },
      {
        id: "mention",
        label: "插入 @路径 到输入框",
        icon: FileCode,
        onSelect: () => insertIntoComposer(`@${entry.relativePath} `),
      },
      { type: "separator", id: "sep-copy" },
      {
        id: "copy-rel",
        label: "复制相对路径",
        icon: Copy,
        onSelect: () => copyText(entry.relativePath),
      },
      {
        id: "copy-abs",
        label: "复制绝对路径",
        icon: Copy,
        onSelect: () => copyText(absPath),
      },
      ...(entry.isDirectory
        ? [
            { type: "separator" as const, id: "sep-term" },
            {
              id: "cd-term",
              label: "在右侧终端 cd 进入此目录",
              icon: TerminalSquare,
              onSelect: () => runInTerminal(`cd -- ${shellSingleQuote(absPath)}`),
            },
          ]
        : []),
    ]);
  };

  const reportData = detail?.mcpReport;

  const tabs: ReadonlyArray<{
    key: RightTab;
    label: string;
    icon: typeof FileText;
    badge?: number;
  }> = [
    { key: "files", label: "文件", icon: FileText },
    { key: "terminal", label: "终端", icon: TerminalSquare, badge: workspaceTerminals.length || undefined },
    { key: "mcp", label: "MCP", icon: Network, badge: runningMcpCount || undefined },
    { key: "sidechat", label: "BTW", icon: Split, badge: sideSessions.length || undefined },
    { key: "runtime", label: "运行", icon: Activity },
  ];

  return (
    <aside
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-l border-[var(--border)] bg-[var(--surface)]/65"
    >
      {/* Left drag resize handle */}
      <div
        onMouseDown={startWidthResize}
        title="拖动调整右侧栏宽度"
        className="absolute inset-y-0 -left-0.5 z-20 w-1.5 cursor-col-resize bg-transparent transition-colors hover:bg-[var(--accent)]/55"
      />

      {/* Segmented header tabs */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border)] px-2">
        <div className="inline-flex w-full items-center gap-0.5 overflow-x-auto rounded-lg bg-[var(--canvas)] p-0.5">
          {tabs.map(({ key, label, icon: Icon, badge }) => (
            <button
              key={key}
              type="button"
              onClick={() => onTabChange(key)}
              className={cn(
                "inline-flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer",
                tab === key
                  ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-xs"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{label}</span>
              {badge !== undefined && badge > 0 && (
                <span className="rounded-full bg-[var(--accent)]/20 px-1 font-mono-code text-[9.5px] text-[#51a2ff]">
                  {badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Body */}
      {tab === "terminal" ? (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--terminal-bg)]">
          {/* Terminal tab bar */}
          <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-[var(--border)] bg-[var(--surface)]/70 px-2">
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
              {workspaceTerminals.map(t => (
                <div
                  key={t.id}
                  onClick={() => setActiveTermId(t.id)}
                  onContextMenu={e =>
                    openContextMenu(e, [
                      {
                        id: "new-term",
                        label: "新建终端标签",
                        icon: Plus,
                        onSelect: () => handleCreateTerminal(),
                      },
                      {
                        id: "clear-term",
                        label: "清空屏幕 (Ctrl+L)",
                        icon: TerminalSquare,
                        onSelect: () => api.send({ type: "terminal.input", terminalId: t.id, data: "\x0c" }),
                      },
                      {
                        id: "copy-cwd",
                        label: "复制终端工作目录",
                        icon: Copy,
                        onSelect: () => copyText(t.cwd),
                      },
                      { type: "separator", id: "sep" },
                      {
                        id: "kill-term",
                        label: "关闭此终端",
                        icon: X,
                        danger: true,
                        onSelect: () => handleKillTerminal(t.id),
                      },
                    ])
                  }
                  className={cn(
                    "group flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer",
                    currentTermId === t.id
                      ? "border-[var(--border-strong)] bg-[var(--canvas)] text-[var(--foreground)]"
                      : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)]",
                  )}
                >
                  <span className="max-w-[90px] truncate">{t.title}</span>
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      void handleKillTerminal(t.id);
                    }}
                    className="rounded p-0.5 opacity-60 hover:bg-[var(--sidebar-row-active)] hover:opacity-100"
                    aria-label="关闭终端"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              {workspace && (
                <Button variant="ghost-muted" size="icon-xs" onClick={() => void handleCreateTerminal()} title="新建终端">
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
            {onDockTerminalBottom && (
              <Button
                variant="ghost-muted"
                size="icon-xs"
                onClick={onDockTerminalBottom}
                title="同时展开底部宽终端面板"
              >
                <PanelBottom className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>

          {/* Terminal viewport */}
          <div
            className="min-h-0 flex-1 overflow-hidden"
            onContextMenu={e => {
              if (!currentTermId) return;
              openContextMenu(e, [
                {
                  id: "paste",
                  label: "粘贴剪贴板到终端",
                  icon: Copy,
                  onSelect: async () => {
                    const text = await navigator.clipboard.readText().catch(() => "");
                    if (text) api.send({ type: "terminal.input", terminalId: currentTermId, data: text });
                  },
                },
                {
                  id: "clear",
                  label: "清屏 (clear)",
                  icon: TerminalSquare,
                  onSelect: () => api.send({ type: "terminal.input", terminalId: currentTermId, data: "clear\n" }),
                },
                {
                  id: "ctrl-c",
                  label: "发送 Ctrl+C 中断",
                  icon: Square,
                  danger: true,
                  onSelect: () => api.send({ type: "terminal.input", terminalId: currentTermId, data: "\x03" }),
                },
                { type: "separator", id: "sep" },
                {
                  id: "new",
                  label: "新建终端标签",
                  icon: Plus,
                  onSelect: () => handleCreateTerminal(),
                },
              ]);
            }}
          >
            {!workspace ? (
              <div className="flex h-full items-center justify-center px-4 text-center text-[12px] text-[var(--muted-foreground)]">
                请先选择一个工作区以在右侧栏使用独立终端
              </div>
            ) : !currentTermId ? (
              <div className="flex h-full flex-col items-center justify-center gap-2.5 px-4 text-center text-[12px] text-[var(--muted-foreground)]">
                <TerminalSquare className="h-5 w-5 opacity-50" />
                <p className="max-w-full truncate font-mono-code text-[11px]">{workspace.rootPath}</p>
                <Button variant="secondary" size="sm" onClick={() => void handleCreateTerminal()}>
                  <Plus className="h-3.5 w-3.5" />
                  <span>在此工作区启动终端</span>
                </Button>
              </div>
            ) : (
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center text-[12px] text-[var(--muted-foreground)]">
                    正在加载终端…
                  </div>
                }
              >
                <TerminalViewport key={currentTermId} terminalId={currentTermId} theme={theme} />
              </Suspense>
            )}
          </div>
        </div>
      ) : tab === "sidechat" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!workspace ? (
            <div className="flex h-full flex-col items-center justify-center px-4 text-center text-[12px] text-[var(--muted-foreground)]">
              <Split className="h-5 w-5 opacity-50" />
              <p className="mt-2">选择工作区与会话后可使用 /btw 并发侧聊</p>
            </div>
          ) : (
            <SideChatPanel
              sideSessions={sideSessions}
              activeSideSessionId={sideChatSessionId}
              detail={sideChatDetail}
              onSelectSideSession={id => selectSideChat(id)}
              onCreateSideChat={async q => {
                await openSideChat(q);
              }}
              onSendSideMessage={async (sid, content) => {
                const res = await api.sendMessage(sid, { content });
                if ("conflict" in res) throw new Error(res.message);
                reloadSideChat(sid);
              }}
              onCancelSideSession={async sid => {
                await api.cancel(sid);
                await refresh();
                reloadSideChat(sid);
              }}
              onPromoteToMain={sid => {
                const target = data.sessions.find(s => s.id === sid);
                if (target) select({ workspaceId: target.workspaceId, sessionId: target.id });
              }}
              onDeleteSideSession={async sid => {
                const ok = await confirm("删除侧边对话", "确认删除该并发侧边对话及其历史记录？", "删除", true);
                if (!ok) return;
                await api.deleteSession(sid);
                if (sideChatSessionId === sid) selectSideChat(null);
                await refresh();
              }}
            />
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {!workspace ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-[12px] text-[var(--muted-foreground)]">
              <Folder className="h-5 w-5 opacity-50" />
              <p className="mt-2">选择工作区后查看文件、终端、MCP 与运行态</p>
            </div>
          ) : tab === "files" ? (
            <div className="flex h-full flex-col gap-2">
              <div className="flex items-center justify-between gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-2 py-1.5">
                <div className="flex min-w-0 items-center gap-1">
                  {relPath && (
                    <Button variant="ghost-muted" size="icon-xs" onClick={() => void navigateDir(parentPath)}>
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  <span className="truncate font-mono-code text-[11px] text-[var(--muted-foreground)]">
                    /{relPath}
                  </span>
                </div>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  onClick={() => void navigateDir(relPath)}
                  title="刷新目录"
                >
                  <RefreshCw className={cn("h-3 w-3", loadingFiles && "animate-spin")} />
                </Button>
              </div>

              {preview ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--canvas)]">
                  <div className="flex items-center justify-between border-b border-[var(--border)] px-2.5 py-1.5">
                    <button
                      type="button"
                      onClick={() => setPreview(null)}
                      className="inline-flex min-w-0 items-center gap-1 text-[11.5px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                    >
                      <ChevronLeft className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate font-mono-code">{preview.relativePath}</span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="ghost-muted"
                        size="icon-xs"
                        title="插入 @路径 到输入框"
                        onClick={() => insertIntoComposer(`@${preview.relativePath} `)}
                      >
                        <FileCode className="h-3 w-3" />
                      </Button>
                      {!preview.binary && <CopyButton text={preview.content} />}
                    </div>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto p-2.5">
                    {preview.binary ? (
                      <p className="text-[11.5px] text-[var(--muted-foreground)]">
                        二进制文件（{preview.size} bytes），不支持文本预览。
                      </p>
                    ) : (
                      <pre className="font-mono-code text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--foreground)]/90">
                        {preview.content}
                      </pre>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-0.5">
                  {entries.length === 0 ? (
                    <p className="py-8 text-center text-[12px] text-[var(--muted-foreground)]">空目录</p>
                  ) : (
                    entries.map(entry => (
                      <button
                        key={entry.relativePath}
                        type="button"
                        onClick={() =>
                          entry.isDirectory
                            ? void navigateDir(entry.relativePath)
                            : void openFile(entry.relativePath)
                        }
                        onContextMenu={e => openFileEntryContextMenu(e, entry)}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-[var(--foreground)]/90 transition-colors hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {entry.isDirectory ? (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-[#51a2ff]" />
                          ) : (
                            <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                          )}
                          <span className="truncate font-mono-code text-[11.5px]">{entry.name}</span>
                        </span>
                        {!entry.isDirectory && (
                          <span className="shrink-0 font-mono-code text-[10px] text-[var(--muted-foreground)]">
                            {entry.size < 1024 ? `${entry.size}B` : `${(entry.size / 1024).toFixed(1)}K`}
                          </span>
                        )}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          ) : tab === "mcp" ? (
            <div className="space-y-4">
              {/* Verification status card */}
              <div className="rounded-xl border border-[var(--border)] bg-[var(--canvas)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium">
                    {reportData?.verificationStatus === "verified" ? (
                      <>
                        <ShieldCheck className="h-4 w-4 text-emerald-400" />
                        <span className="text-emerald-400">MCP 隔离已核验</span>
                      </>
                    ) : reportData?.verificationStatus === "unauthorized_detected" ? (
                      <>
                        <ShieldAlert className="h-4 w-4 text-rose-400" />
                        <span className="text-rose-400">发现未授权服务</span>
                      </>
                    ) : (
                      <>
                        <ShieldQuestion className="h-4 w-4 text-[var(--muted-foreground)]" />
                        <span className="text-[var(--muted-foreground)]">尚未执行运行态核验</span>
                      </>
                    )}
                  </div>
                  {session && (
                    <Button variant="outline" size="xs" disabled={auditing} onClick={() => void handleAuditMcp()}>
                      <RefreshCw className={cn("h-3 w-3", auditing && "animate-spin")} />
                      <span>核验</span>
                    </Button>
                  )}
                </div>

                {reportData && (
                  <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center">
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5">
                      <div className="font-mono-code text-[13px] font-semibold text-[var(--foreground)]">
                        {reportData.configuredServerNames.length}
                      </div>
                      <div className="text-[10.5px] text-[var(--muted-foreground)]">已配置</div>
                    </div>
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5">
                      <div className="font-mono-code text-[13px] font-semibold text-[var(--foreground)]">
                        {reportData.connectedServerNames.length}
                      </div>
                      <div className="text-[10.5px] text-[var(--muted-foreground)]">已连接</div>
                    </div>
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5">
                      <div className="font-mono-code text-[13px] font-semibold text-[var(--foreground)]">
                        {reportData.discoveredServers.reduce((acc, s) => acc + s.tools.length, 0)}
                      </div>
                      <div className="text-[10.5px] text-[var(--muted-foreground)]">工具数</div>
                    </div>
                  </div>
                )}
              </div>

              {/* Workspace allowlist & One-Click Managed Local Service Launcher */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11.5px] font-semibold text-[var(--foreground)]">工作区 MCP 白名单</span>
                  <button
                    type="button"
                    onClick={() => settings("mcp")}
                    className="text-[11px] text-[#51a2ff] hover:underline cursor-pointer"
                  >
                    管理资源库
                  </button>
                </div>
                <div className="space-y-2">
                  {data.mcpServers.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--border)] px-3 py-5 text-center text-[11.5px] text-[var(--muted-foreground)]">
                      <p>尚未登记 MCP 服务</p>
                      <Button variant="outline" size="xs" className="mt-2" onClick={() => settings("mcp")}>
                        <Plus className="h-3 w-3" />
                        <span>前往 MCP 资源库登记或导入</span>
                      </Button>
                    </div>
                  ) : (
                    data.mcpServers.map(srv => {
                      const policy = (policies ?? []).find(p => p.mcpServerId === srv.id);
                      const enabled = Boolean(policy?.allowed && policy?.enabledByDefault);
                      const hasService = Boolean(srv.serviceConfig?.command);
                      const svc = mcpServiceById.get(srv.id);
                      const status = svc?.status ?? "stopped";
                      const canStop = status === "running" || status === "starting";
                      const showService = hasService || canStop;
                      const busy = busyServiceId === srv.id;
                      const showLogs = expandedLogId === srv.id;
                      return (
                        <div
                          key={srv.id}
                          className="rounded-xl border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5"
                          onContextMenu={e =>
                            openContextMenu(e, [
                              ...(showService
                                ? [
                                    {
                                      id: "toggle-svc",
                                      label: canStop ? "停止本地服务" : "一键启动本地服务",
                                      icon: canStop ? Square : Play,
                                      onSelect: () =>
                                        handleServiceAction(
                                          srv,
                                          canStop ? "stop" : "start",
                                        ),
                                    },
                                    ...(hasService
                                      ? [
                                          {
                                            id: "restart-svc",
                                            label: "重启本地服务",
                                            icon: RotateCw,
                                            onSelect: () => handleServiceAction(srv, "restart"),
                                          },
                                        ]
                                      : []),
                                    { type: "separator" as const, id: "sep-svc" },
                                  ]
                                : []),
                              ...(srv.url
                                ? [
                                    {
                                      id: "copy-url",
                                      label: "复制服务地址",
                                      icon: Copy,
                                      onSelect: () => copyText(srv.url!),
                                    },
                                  ]
                                : []),
                              {
                                id: "open-settings",
                                label: "在设置中编辑配置",
                                icon: Network,
                                onSelect: () => settings("mcp"),
                              },
                            ])
                          }
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate font-mono-code text-[12px] font-medium text-[var(--foreground)]">
                                  {srv.name}
                                </span>
                                {showService && (
                                  <Badge
                                    tone={
                                      status === "running"
                                        ? "success"
                                        : status === "starting"
                                          ? "accent"
                                          : status === "error"
                                            ? "danger"
                                            : "neutral"
                                    }
                                  >
                                    {status === "running"
                                      ? `运行中${svc?.pid ? ` · ${svc.pid}` : ""}`
                                      : status === "starting"
                                        ? "启动中"
                                        : status === "error"
                                          ? "异常"
                                          : "未启动"}
                                  </Badge>
                                )}
                              </div>
                              <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                                {srv.description || srv.url || srv.transport}
                              </div>
                            </div>
                            <Switch
                              checked={enabled}
                              onChange={checked => void handleToggleWorkspaceMcp(srv.id, checked)}
                              label={`为工作区启用 ${srv.name}`}
                            />
                          </div>

                          {/* One-click managed local service controls */}
                          {showService && (
                            <div className="mt-2 space-y-1.5 border-t border-[var(--border)]/70 pt-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {canStop ? (
                                  <>
                                    <Button
                                      variant="destructive-outline"
                                      size="xs"
                                      disabled={busy}
                                      onClick={() => void handleServiceAction(srv, "stop")}
                                    >
                                      <Square className="h-2.5 w-2.5 fill-current" />
                                      <span>停止</span>
                                    </Button>
                                    {hasService && (
                                      <Button
                                        variant="outline"
                                        size="xs"
                                        disabled={busy}
                                        onClick={() => void handleServiceAction(srv, "restart")}
                                      >
                                        <RotateCw className={cn("h-3 w-3", busy && "animate-spin")} />
                                        <span>重启</span>
                                      </Button>
                                    )}
                                  </>
                                ) : (
                                  <Button
                                    variant="default"
                                    size="xs"
                                    disabled={busy}
                                    onClick={() => void handleServiceAction(srv, "start")}
                                  >
                                    <Play className="h-2.5 w-2.5 fill-current" />
                                    <span>{busy ? "启动中…" : "一键启动"}</span>
                                  </Button>
                                )}
                                <Button
                                  variant="ghost-muted"
                                  size="xs"
                                  onClick={() => setExpandedLogId(showLogs ? null : srv.id)}
                                >
                                  <ScrollText className="h-3 w-3" />
                                  <span>日志{svc?.recentLogs.length ? ` (${svc.recentLogs.length})` : ""}</span>
                                </Button>
                              </div>

                              {svc?.lastError && (
                                <p className="break-all rounded-md bg-rose-500/10 px-2 py-1 font-mono-code text-[10.5px] text-rose-300">
                                  {svc.lastError}
                                </p>
                              )}

                              {showLogs && (
                                <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-[var(--border)] bg-[var(--code-bg)] p-2 font-mono-code text-[10.5px] leading-relaxed text-[var(--foreground)]/85">
                                  {svc?.recentLogs.length ? svc.recentLogs.join("\n") : "暂无日志输出"}
                                </pre>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Discovered servers & tools */}
              {reportData && reportData.discoveredServers.length > 0 && (
                <div>
                  <div className="mb-2 text-[11.5px] font-semibold text-[var(--foreground)]">Agent 实际发现</div>
                  <div className="space-y-2">
                    {reportData.discoveredServers.map(srv => (
                      <div
                        key={srv.name}
                        className="rounded-xl border border-[var(--border)] bg-[var(--canvas)] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-mono-code text-[12px] font-medium text-[var(--foreground)]">
                            {srv.name}
                          </span>
                          <Badge tone={srv.status === "connected" ? "success" : "warning"}>{srv.source}</Badge>
                        </div>
                        {srv.tools.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {srv.tools.map(t => (
                              <span
                                key={t}
                                className="rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 font-mono-code text-[10.5px] text-[var(--muted-foreground)]"
                              >
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Runtime inspector */
            <div className="space-y-3">
              {!session ? (
                <p className="py-8 text-center text-[12px] text-[var(--muted-foreground)]">选择一个会话以查看运行态</p>
              ) : (
                <>
                  <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--canvas)] p-3 text-[12px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--muted-foreground)]">进程状态</span>
                      <Badge tone={session.runtime.processActive ? "success" : "neutral"}>
                        {session.runtime.processActive ? `运行中 (PID ${session.runtime.pid})` : "空闲"}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--muted-foreground)]">Agent 框架</span>
                      <span className="font-medium text-[var(--foreground)]">{agentName(session.agentType)}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--muted-foreground)]">模型 ID</span>
                      <span className="max-w-[160px] truncate font-mono-code text-[11px] text-[var(--foreground)]">
                        {session.runtime.activeModelId || "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--muted-foreground)]">凭证引用</span>
                      <span className="max-w-[160px] truncate font-mono-code text-[11px] text-[var(--muted-foreground)]">
                        {session.runtime.activeSecretRef || "—"}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5 rounded-xl border border-[var(--border)] bg-[var(--canvas)] p-3">
                    <div className="text-[11px] font-medium text-[var(--muted-foreground)]">API 端点</div>
                    <div className="break-all font-mono-code text-[11px] text-[var(--foreground)]">
                      {session.runtime.activeModelBaseUrl || "未启动"}
                    </div>
                    <div className="pt-1.5 text-[11px] font-medium text-[var(--muted-foreground)]">隔离配置目录</div>
                    <div className="break-all font-mono-code text-[11px] text-[var(--foreground)]/85">
                      {session.runtime.isolatedConfigDir || "首次发送时创建"}
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--border)] bg-[var(--canvas)] p-3">
                    <div className="mb-2 text-[11.5px] font-medium text-[var(--foreground)]">本地 Token 统计</div>
                    <div className="grid grid-cols-3 gap-1.5 text-center">
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5">
                        <div className="font-mono-code text-[12.5px] font-semibold">
                          {session.tokenUsage.inputTokens.toLocaleString()}
                        </div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">输入</div>
                      </div>
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5">
                        <div className="font-mono-code text-[12.5px] font-semibold">
                          {session.tokenUsage.outputTokens.toLocaleString()}
                        </div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">输出</div>
                      </div>
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5">
                        <div className="font-mono-code text-[12.5px] font-semibold">
                          {session.tokenUsage.totalTokens.toLocaleString()}
                        </div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">总计</div>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
