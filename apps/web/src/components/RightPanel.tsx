/*
 * Right Panel redesigned after T3 Code's ChatRightPanel, RightPanelTabs, PreviewPanelShell,
 * RightPanelResizeHandle, and PanelLayoutControls (MIT License, Copyright (c) 2026 T3 Tools Inc.).
 */
import {
  Activity,
  ChevronLeft,
  Copy,
  ExternalLink,
  FileCode,
  FileText,
  Folder,
  FolderOpen,
  Maximize2,
  Minimize2,
  Network,
  PanelBottom,
  Play,
  Plus,
  Quote,
  RefreshCw,
  RotateCw,
  ScrollText,
  ShieldCheck,
  Split,
  Square,
  TerminalSquare,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type {
  McpServerDef,
  WorkspaceFileContentResponse,
  WorkspaceFileEntry,
  WorkspaceMcpPolicy,
} from "@hoa/contracts";
import { api } from "../api/client";
import { cn } from "../lib/cn";
import { isWindowsAbsolutePath, workspaceRelativePathOf } from "../lib/fileLinks";
import { agentName, useWorkbench, type RightTab } from "../state";
import { SideChatPanel } from "./SideChatPanel";
import { Badge, Button, CopyButton, Switch } from "./ui/primitives";

const TerminalViewport = lazy(() =>
  import("./TerminalPanel").then(m => ({ default: m.TerminalViewport })),
);

const shellSingleQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

type PanelSurface =
  | { id: RightTab; kind: RightTab }
  | {
      id: string;
      kind: "file";
      absolutePath: string;
      relativePath?: string;
      targetLine?: number;
      targetEndLine?: number;
      focusNonce?: number;
    };

interface FilePreviewData {
  displayPath: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string;
}

function FileCodeViewer({
  content,
  targetLine,
  targetEndLine,
  focusNonce,
}: {
  content: string;
  targetLine?: number;
  targetEndLine?: number;
  focusNonce?: number;
}) {
  const lines = useMemo(() => content.split(/\r?\n/), [content]);
  const highlightRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!targetLine || !highlightRef.current) return;
    highlightRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [targetLine, targetEndLine, focusNonce, content]);

  const end = targetLine ? Math.max(targetLine, targetEndLine ?? targetLine) : undefined;

  return (
    <div className="font-mono-code text-[length:var(--font-size-code,12px)] leading-relaxed text-[var(--foreground)]/90">
      {lines.map((lineText, idx) => {
        const lineNum = idx + 1;
        const isHighlighted = targetLine !== undefined && end !== undefined && lineNum >= targetLine && lineNum <= end;
        return (
          <div
            key={lineNum}
            ref={lineNum === targetLine ? highlightRef : undefined}
            className={cn(
              "flex min-w-0 gap-3 px-2 py-0.5 rounded-xs",
              isHighlighted && "bg-[#346bf1]/16 border-l-2 border-[var(--accent)] -ml-[2px]",
            )}
          >
            <span className="w-9 shrink-0 select-none text-right text-[11px] tabular-nums text-[var(--muted-foreground)]/60">
              {lineNum}
            </span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
              {lineText.length > 0 ? lineText : "\u00a0"}
            </span>
          </div>
        );
      })}
    </div>
  );
}

const SURFACE_META: Record<
  RightTab,
  { label: string; description: string; icon: typeof FileText }
> = {
  files: { label: "文件", description: "浏览工作区目录与打开代码文件", icon: FileText },
  terminal: { label: "终端", description: "按工作区隔离的独立交互终端", icon: TerminalSquare },
  mcp: { label: "MCP", description: "工作区 MCP 白名单与本地服务控制", icon: Network },
  sidechat: { label: "BTW 侧聊", description: "不打断主任务的并发分支提问", icon: Split },
  runtime: { label: "运行", description: "进程 PID、端点、Token 与安全审计", icon: Activity },
};

function basenameOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.at(-1) || path;
}

export interface RightPanelProps {
  tab: RightTab;
  tabNonce?: number;
  fileOpenRequest?: {
    path: string;
    line?: number;
    endLine?: number;
    nonce: number;
  } | null;
  onFileOpenHandled?: (nonce: number) => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  onClose?: () => void;
  onTabChange: (tab: RightTab) => void;
  onActiveSurfaceChange?: (surfaceId: string | null) => void;
  onDockTerminalBottom?: () => void;
}

export function RightPanel({
  tab,
  tabNonce = 0,
  fileOpenRequest = null,
  onFileOpenHandled,
  maximized = false,
  onToggleMaximize,
  onClose,
  onTabChange,
  onActiveSurfaceChange,
  onDockTerminalBottom,
}: RightPanelProps) {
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
    revealInExplorer,
    openPathInOs,
    runInTerminal,
    setPolicies,
    refresh,
    reloadDetails,
    report,
    settings,
    confirm,
  } = useWorkbench();

  // T3-style resizable width persisted in localStorage
  const [width, setWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem("hoa-right-width"));
    return Number.isFinite(raw) && raw >= 300 && raw <= 860 ? raw : 380;
  });
  const [resizing, setResizing] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  // T3 Code dynamic surface tabs (default: files + mcp; plus opened files / terminal / btw / runtime)
  const [surfaces, setSurfaces] = useState<PanelSurface[]>([
    { id: "files", kind: "files" },
    { id: "mcp", kind: "mcp" },
  ]);
  const [activeSurfaceId, setActiveSurfaceId] = useState<string | null>(tab);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);

  // Files state & opened file contents cache
  const [relPath, setRelPath] = useState("");
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [openFiles, setOpenFiles] = useState<Record<string, FilePreviewData>>({});
  const [loadingFiles, setLoadingFiles] = useState(false);
  const workspaceGenRef = useRef(0);
  const dirReqRef = useRef(0);
  const handledFileNonceRef = useRef(0);

  // Terminal tab state
  const [activeTermId, setActiveTermId] = useState<string | null>(null);

  // MCP state
  const [auditing, setAuditing] = useState(false);
  const [busyServiceId, setBusyServiceId] = useState<string | null>(null);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  useEffect(() => {
    localStorage.setItem("hoa-right-width", String(width));
  }, [width]);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  // Close "+" surface launcher menu on outside click
  useEffect(() => {
    if (!addMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [addMenuOpen]);

  // Sync external tab selection (e.g. TopBar / slash command / /btw opening a specific surface)
  useEffect(() => {
    setSurfaces(prev => (prev.some(s => s.id === tab) ? prev : [...prev, { id: tab, kind: tab }]));
    setActiveSurfaceId(tab);
  }, [tab, tabNonce]);

  useEffect(() => {
    onActiveSurfaceChange?.(activeSurfaceId);
  }, [activeSurfaceId, onActiveSurfaceChange]);

  // Reset workspace-scoped file browser & close stale file tabs on workspace switch
  useEffect(() => {
    const gen = ++workspaceGenRef.current;
    const reqId = ++dirReqRef.current;
    setRelPath("");
    setEntries([]);
    setOpenFiles({});
    setSurfaces(prev => prev.filter(s => s.kind !== "file"));
    setActiveSurfaceId(curr => (curr?.startsWith("file:") ? "files" : curr));
    if (!workspace) {
      setLoadingFiles(false);
      return;
    }
    setLoadingFiles(true);
    void api
      .files(workspace.id, "")
      .then(res => {
        if (workspaceGenRef.current === gen && dirReqRef.current === reqId) {
          setEntries(res.entries);
        }
      })
      .catch(err => {
        if (workspaceGenRef.current === gen && dirReqRef.current === reqId) report(err);
      })
      .finally(() => {
        if (workspaceGenRef.current === gen && dirReqRef.current === reqId) setLoadingFiles(false);
      });
  }, [workspace?.id, report]);

  const workspaceTerminals = useMemo(
    () => (workspace ? data.terminals.filter(t => t.workspaceId === workspace.id) : []),
    [data.terminals, workspace],
  );

  const sideSessions = useMemo(
    () =>
      workspace
        ? data.sessions
            .filter(s => s.workspaceId === workspace.id && s.isSideChat)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        : [],
    [data.sessions, workspace],
  );

  const runningSideCount = useMemo(
    () => sideSessions.filter(s => s.status === "running" || s.status === "waiting_approval").length,
    [sideSessions],
  );

  const mcpServiceById = useMemo(
    () => new Map(data.mcpServices.map(s => [s.mcpServerId, s])),
    [data.mcpServices],
  );

  const runningMcpCount = useMemo(
    () => data.mcpServices.filter(s => s.status === "running" || s.status === "starting").length,
    [data.mcpServices],
  );

  const currentTermId =
    workspaceTerminals.find(t => t.id === activeTermId)?.id ?? workspaceTerminals[0]?.id ?? null;

  const activeSurface = useMemo(
    () => surfaces.find(s => s.id === activeSurfaceId) ?? null,
    [surfaces, activeSurfaceId],
  );

  const openOrFocusSurface = (target: RightTab) => {
    setAddMenuOpen(false);
    setSurfaces(prev => (prev.some(s => s.id === target) ? prev : [...prev, { id: target, kind: target }]));
    setActiveSurfaceId(target);
    onTabChange(target);
  };

  const closeSurface = (surfaceId: string) => {
    setSurfaces(prev => {
      const idx = prev.findIndex(s => s.id === surfaceId);
      if (idx === -1) return prev;
      const next = prev.filter(s => s.id !== surfaceId);
      if (activeSurfaceId === surfaceId) {
        const fallback = next[Math.min(idx, next.length - 1)] ?? null;
        setActiveSurfaceId(fallback?.id ?? null);
        if (fallback && fallback.kind !== "file") onTabChange(fallback.kind);
      }
      return next;
    });
    if (surfaceId.startsWith("file:")) {
      const key = surfaceId.slice(5);
      setOpenFiles(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const closeOtherSurfaces = (keepId: string) => {
    const kept = surfaces.find(s => s.id === keepId);
    setSurfaces(prev => prev.filter(s => s.id === keepId));
    setActiveSurfaceId(keepId);
    if (kept && kept.kind !== "file") onTabChange(kept.kind);
    setOpenFiles(prev => {
      if (!keepId.startsWith("file:")) return {};
      const rp = keepId.slice(5);
      return prev[rp] ? { [rp]: prev[rp] } : {};
    });
  };

  const closeSurfacesToRight = (surfaceId: string) => {
    const target = surfaces.find(s => s.id === surfaceId);
    setSurfaces(prev => {
      const idx = prev.findIndex(s => s.id === surfaceId);
      if (idx === -1) return prev;
      const next = prev.slice(0, idx + 1);
      const removedFiles = prev
        .slice(idx + 1)
        .filter((s): s is Extract<PanelSurface, { kind: "file" }> => s.kind === "file")
        .map(s => s.absolutePath);
      if (removedFiles.length > 0) {
        setOpenFiles(curr => {
          const updated = { ...curr };
          for (const rp of removedFiles) delete updated[rp];
          return updated;
        });
      }
      if (activeSurfaceId && !next.some(s => s.id === activeSurfaceId)) {
        setActiveSurfaceId(surfaceId);
        if (target && target.kind !== "file") onTabChange(target.kind);
      }
      return next;
    });
  };

  const startWidthResize = (e: ReactMouseEvent) => {
    e.preventDefault();
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startWidth = width;
    setResizing(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    const onMove = (ev: MouseEvent) => {
      const delta = startX - ev.clientX;
      setWidth(Math.max(300, Math.min(860, startWidth + delta)));
    };
    const cleanup = () => {
      dragCleanupRef.current = null;
      setResizing(false);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);
  };

  const navigateDir = async (target: string) => {
    if (!workspace) return;
    const gen = workspaceGenRef.current;
    const reqId = ++dirReqRef.current;
    setLoadingFiles(true);
    try {
      const res = await api.files(workspace.id, target);
      if (workspaceGenRef.current !== gen || dirReqRef.current !== reqId) return;
      setRelPath(res.relativePath);
      setEntries(res.entries);
    } catch (err) {
      if (workspaceGenRef.current === gen && dirReqRef.current === reqId) report(err);
    } finally {
      if (workspaceGenRef.current === gen && dirReqRef.current === reqId) setLoadingFiles(false);
    }
  };

  const openFileAsTab = async (
    targetPath: string,
    options?: { isRelative?: boolean; line?: number; endLine?: number },
  ) => {
    const gen = workspaceGenRef.current;
    const isWorkspaceRelative =
      options?.isRelative === true && Boolean(workspace);
    let resolvedTargetPath = targetPath;
    if (!isWorkspaceRelative && isWindowsAbsolutePath(targetPath) && window.hoaDesktop?.toLocalBackendPath && api.backendId) {
      const translated = await window.hoaDesktop
        .toLocalBackendPath({ backendId: api.backendId, path: targetPath })
        .catch(() => null);
      if (translated) resolvedTargetPath = translated;
    }
    const derivedRel =
      isWorkspaceRelative
        ? resolvedTargetPath
        : workspace
          ? workspaceRelativePathOf(resolvedTargetPath, workspace.rootPath)
          : null;
    const absolutePath =
      isWorkspaceRelative && workspace
        ? `${workspace.rootPath.replace(/\/+$/, "")}/${resolvedTargetPath.replace(/^\/+/, "")}`
        : resolvedTargetPath;
    const surfaceId = `file:${absolutePath}`;

    try {
      let preview: FilePreviewData;
      if (workspace && derivedRel !== null && derivedRel !== "") {
        const res: WorkspaceFileContentResponse = await api.fileContent(workspace.id, derivedRel);
        preview = {
          displayPath: res.relativePath,
          size: res.size,
          binary: res.binary,
          truncated: res.truncated,
          content: res.content,
        };
      } else {
        const res = await api.localFileContent(absolutePath);
        preview = {
          displayPath: res.path,
          size: res.size,
          binary: res.binary,
          truncated: res.truncated,
          content: res.content,
        };
      }
      if (workspaceGenRef.current !== gen) return;
      const focusNonce = Date.now();
      setOpenFiles(prev => ({ ...prev, [absolutePath]: preview }));
      setSurfaces(prev => {
        const nextSurface: PanelSurface = {
          id: surfaceId,
          kind: "file",
          absolutePath,
          ...(derivedRel ? { relativePath: derivedRel } : {}),
          ...(options?.line !== undefined ? { targetLine: options.line } : {}),
          ...(options?.endLine !== undefined ? { targetEndLine: options.endLine } : {}),
          focusNonce,
        };
        return prev.some(s => s.id === surfaceId)
          ? prev.map(s => (s.id === surfaceId ? nextSurface : s))
          : [...prev, nextSurface];
      });
      setActiveSurfaceId(surfaceId);
    } catch (err) {
      if (workspaceGenRef.current === gen) report(err);
    }
  };

  // React to external file-open requests (e.g. clicking a Markdown artifact hyperlink)
  useEffect(() => {
    if (!fileOpenRequest || fileOpenRequest.nonce === handledFileNonceRef.current) return;
    handledFileNonceRef.current = fileOpenRequest.nonce;
    onFileOpenHandled?.(fileOpenRequest.nonce);
    void openFileAsTab(fileOpenRequest.path, {
      line: fileOpenRequest.line,
      endLine: fileOpenRequest.endLine,
    });
  }, [fileOpenRequest, onFileOpenHandled]);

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
        label: entry.isDirectory ? "进入目录" : "在新标签中打开预览",
        icon: entry.isDirectory ? Folder : FileText,
        onSelect: () =>
          entry.isDirectory
            ? navigateDir(entry.relativePath)
            : openFileAsTab(entry.relativePath, { isRelative: true }),
      },
      {
        id: "reveal-explorer",
        label: entry.isDirectory ? "在资源管理器中打开目录" : "在资源管理器中显示",
        icon: FolderOpen,
        onSelect: () => void revealInExplorer(absPath, { openDirectory: entry.isDirectory }),
      },
      ...(window.hoaDesktop?.openPathInOs
        ? [
            {
              id: "open-os",
              label: "使用系统默认程序打开",
              icon: ExternalLink,
              onSelect: () => void openPathInOs(absPath),
            },
          ]
        : []),
      { type: "separator", id: "sep-actions" },
      {
        id: "insert-mention",
        label: "引用 @路径 到输入框",
        icon: FileCode,
        onSelect: () => insertIntoComposer(`@${entry.relativePath} `),
      },
      {
        id: "copy-rel",
        label: "复制相对路径",
        icon: Copy,
        onSelect: () => copyText(entry.relativePath),
      },
      {
        id: "copy-abs",
        label: "复制完整 Linux 路径",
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

  return (
    <aside
      style={maximized ? undefined : { width }}
      className={cn(
        "relative flex h-full min-h-0 min-w-0 flex-col bg-[var(--canvas)]",
        maximized ? "flex-1" : "shrink-0 border-l border-[var(--border)]",
      )}
    >
      {/* T3 Code RightPanelResizeHandle (1px subtle hairline on hover/active, double-click resets) */}
      {!maximized && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右侧面板宽度"
          title="拖动调整右侧面板宽度（双击恢复默认）"
          onMouseDown={startWidthResize}
          onDoubleClick={() => setWidth(380)}
          className="group absolute inset-y-0 left-0 z-30 w-1.5 -ml-[2px] cursor-col-resize select-none"
        >
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute inset-y-0 left-[2px] w-px transition-colors duration-150",
              resizing
                ? "bg-[var(--accent)]"
                : "bg-transparent group-hover:bg-[var(--border-strong)] group-active:bg-[var(--accent)]",
            )}
          />
        </div>
      )}

      {/* T3 Code RightPanelTabs Header Strip */}
      <div className="flex h-[38px] shrink-0 items-center gap-1 border-b border-[var(--border)] bg-[var(--chrome)] px-2">
        {/* Scrollable dynamic surface tabs */}
        <div role="tablist" aria-label="右侧面板标签" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {surfaces.map(surface => {
            const isActive = activeSurfaceId === surface.id;
            const isFile = surface.kind === "file";
            const meta = isFile ? null : SURFACE_META[surface.kind];
            const Icon = isFile ? FileCode : meta!.icon;
            const title = isFile ? basenameOf(surface.relativePath ?? surface.absolutePath) : meta!.label;
            const badgeCount =
              surface.kind === "terminal"
                ? workspaceTerminals.length
                : surface.kind === "mcp"
                  ? runningMcpCount
                  : surface.kind === "sidechat"
                    ? sideSessions.length
                    : 0;
            const hasLiveDot =
              (surface.kind === "mcp" && runningMcpCount > 0) ||
              (surface.kind === "sidechat" && runningSideCount > 0) ||
              (surface.kind === "runtime" && Boolean(session?.runtime.processActive));

            return (
              <div
                key={surface.id}
                onAuxClick={e => {
                  if (e.button === 1) {
                    e.preventDefault();
                    closeSurface(surface.id);
                  }
                }}
                onContextMenu={e =>
                  openContextMenu(e, [
                    {
                      id: "close-tab",
                      label: "关闭标签",
                      icon: X,
                      onSelect: () => closeSurface(surface.id),
                    },
                    {
                      id: "close-others",
                      label: "关闭其他标签",
                      disabled: surfaces.length <= 1,
                      onSelect: () => closeOtherSurfaces(surface.id),
                    },
                    {
                      id: "close-right",
                      label: "关闭右侧标签",
                      disabled: surfaces.at(-1)?.id === surface.id,
                      onSelect: () => closeSurfacesToRight(surface.id),
                    },
                    ...(isFile
                      ? [
                          { type: "separator" as const, id: "sep-file" },
                          {
                            id: "reveal-file-tab",
                            label: "在资源管理器中显示",
                            icon: FolderOpen,
                            onSelect: () => void revealInExplorer(surface.absolutePath),
                          },
                          ...(window.hoaDesktop?.openPathInOs
                            ? [
                                {
                                  id: "open-file-os",
                                  label: "使用系统默认程序打开",
                                  icon: ExternalLink,
                                  onSelect: () => void openPathInOs(surface.absolutePath),
                                },
                              ]
                            : []),
                          {
                            id: "copy-file-path",
                            label: surface.relativePath ? "复制相对路径" : "复制完整路径",
                            icon: Copy,
                            onSelect: () => copyText(surface.relativePath ?? surface.absolutePath),
                          },
                          ...(surface.relativePath
                            ? [
                                {
                                  id: "insert-file-mention",
                                  label: "引用 @路径 到输入框",
                                  icon: FileCode,
                                  onSelect: () => insertIntoComposer(`@${surface.relativePath} `),
                                },
                              ]
                            : []),
                        ]
                      : []),
                  ])
                }
                className={cn(
                  "group/tab relative flex h-7 max-w-[152px] shrink-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium transition-colors select-none",
                  isActive
                    ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-2xs ring-1 ring-inset ring-[var(--border)]"
                    : "text-[var(--muted-foreground)] hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)]",
                )}
              >
                {/* T3 Code PanelTabCloseButton: icon morphs into close button on hover */}
                <button
                  type="button"
                  aria-label={`关闭 ${title}`}
                  onClick={e => {
                    e.stopPropagation();
                    closeSurface(surface.id);
                  }}
                  className="relative flex h-4 w-4 shrink-0 items-center justify-center rounded-xs text-[var(--muted-foreground)] hover:bg-[var(--sidebar-row-active)] hover:text-[var(--foreground)] cursor-pointer"
                >
                  <Icon className="h-3.5 w-3.5 transition-opacity group-hover/tab:opacity-0" />
                  <X className="absolute h-3 w-3 opacity-0 transition-opacity group-hover/tab:opacity-100" />
                  {hasLiveDot && (
                    <span
                      aria-hidden
                      className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400 transition-opacity group-hover/tab:opacity-0"
                    />
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  title={isFile ? (surface.relativePath ?? surface.absolutePath) : meta?.description}
                  onClick={() => {
                    setActiveSurfaceId(surface.id);
                    if (!isFile) onTabChange(surface.kind);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1 truncate text-left outline-none cursor-pointer"
                >
                  <span className="min-w-0 truncate">{title}</span>
                  {badgeCount > 0 && (
                    <span className="shrink-0 rounded-full bg-[var(--surface)] px-1 font-mono-code text-[9.5px] text-[var(--muted-foreground)]">
                      {badgeCount}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>

        {/* T3 Code "+" Add Surface Launcher Menu (placed outside overflow-x scroller so dropdown never clips) */}
        <div className="relative shrink-0" ref={addMenuRef}>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="打开或添加面板标签"
            title="打开面板标签"
            onClick={() => setAddMenuOpen(v => !v)}
            className="h-7 w-7"
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
          {addMenuOpen && (
            <div className="dropdown-glass absolute right-0 top-8 z-40 w-52 rounded-xl p-1">
              <div className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                工作表面板
              </div>
              {(["files", "terminal", "mcp", "sidechat", "runtime"] as const).map(kind => {
                const meta = SURFACE_META[kind];
                const Icon = meta.icon;
                const alreadyOpen = surfaces.some(s => s.id === kind);
                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => openOrFocusSurface(kind)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-[var(--foreground)] transition-colors hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                      <span>{meta.label}</span>
                    </span>
                    {alreadyOpen && (
                      <span className="text-[10px] text-[var(--muted-foreground)]">已打开</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* T3 Code PanelLayoutControls (Maximize / Restore + Close) */}
        <div className="flex shrink-0 items-center gap-0.5 pl-1">
          {onToggleMaximize && (
            <Button
              variant="ghost-muted"
              size="icon-xs"
              onClick={onToggleMaximize}
              title={maximized ? "还原右侧面板宽度" : "最大化右侧面板"}
              className="h-7 w-7"
            >
              {maximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </Button>
          )}
          {onClose && (
            <Button
              variant="ghost-muted"
              size="icon-xs"
              onClick={onClose}
              title="关闭右侧面板"
              className="h-7 w-7"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* Surface Body */}
      {!activeSurface ? (
        /* T3 Code RightPanelEmptyState */
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-6 text-center">
          <p className="text-[12.5px] font-medium text-[var(--foreground)]">打开一个辅助面板</p>
          <p className="mt-1 text-[11.5px] text-[var(--muted-foreground)]">
            文件、终端、MCP、/btw 侧聊与运行诊断均可作为独立标签自由组合
          </p>
          <div className="mt-4 grid w-full max-w-[260px] grid-cols-1 gap-1.5">
            {(["files", "terminal", "mcp", "sidechat", "runtime"] as const).map(kind => {
              const meta = SURFACE_META[kind];
              const Icon = meta.icon;
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => openOrFocusSurface(kind)}
                  className="flex items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
                >
                  <Icon className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-[var(--foreground)]">{meta.label}</div>
                    <div className="truncate text-[10.5px] text-[var(--muted-foreground)]">{meta.description}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : activeSurface.kind === "file" ? (
        /* Dedicated File Viewer Tab */
        (() => {
          const preview = openFiles[activeSurface.absolutePath];
          return (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--canvas)]">
              <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)]/60 px-3">
                <span
                  className="min-w-0 truncate font-mono-code text-[11.5px] text-[var(--muted-foreground)]"
                  title={activeSurface.absolutePath}
                >
                  {activeSurface.relativePath ?? activeSurface.absolutePath}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  {activeSurface.relativePath && (
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      title="插入 @路径 到输入框"
                      onClick={() => insertIntoComposer(`@${activeSurface.relativePath} `)}
                    >
                      <FileCode className="h-3 w-3" />
                      <span>@引用</span>
                    </Button>
                  )}
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    title="在资源管理器中显示"
                    onClick={() => void revealInExplorer(activeSurface.absolutePath)}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </Button>
                  {window.hoaDesktop?.openPathInOs && (
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      title="使用系统默认程序打开"
                      onClick={() => void openPathInOs(activeSurface.absolutePath)}
                    >
                      <ExternalLink className="h-3 w-3" />
                    </Button>
                  )}
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    title="重新读取文件"
                    onClick={() =>
                      void openFileAsTab(activeSurface.relativePath ?? activeSurface.absolutePath, {
                        isRelative: Boolean(activeSurface.relativePath),
                        line: activeSurface.targetLine,
                        endLine: activeSurface.targetEndLine,
                      })
                    }
                  >
                    <RefreshCw className="h-3 w-3" />
                  </Button>
                  {preview && !preview.binary && <CopyButton text={preview.content} />}
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-auto p-2">
                {!preview ? (
                  <p className="p-2 text-[12px] text-[var(--muted-foreground)]">正在加载文件…</p>
                ) : preview.binary ? (
                  <div className="flex flex-col items-start gap-2 p-2 text-[12px] text-[var(--muted-foreground)]">
                    <p>二进制文件（{preview.size.toLocaleString()} bytes），不支持文本预览。</p>
                    <div className="flex items-center gap-2">
                      <Button variant="outline" size="xs" onClick={() => void revealInExplorer(activeSurface.absolutePath)}>
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>在资源管理器中显示</span>
                      </Button>
                      {window.hoaDesktop?.openPathInOs && (
                        <Button variant="outline" size="xs" onClick={() => void openPathInOs(activeSurface.absolutePath)}>
                          <ExternalLink className="h-3 w-3" />
                          <span>系统默认程序打开</span>
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <FileCodeViewer
                      content={preview.content}
                      targetLine={activeSurface.targetLine}
                      targetEndLine={activeSurface.targetEndLine}
                      focusNonce={activeSurface.focusNonce}
                    />
                    {preview.truncated && (
                      <p className="mt-2 px-2 text-[11px] text-[var(--muted-foreground)]">
                        文件较大，仅展示前 {(preview.content.length / 1024).toFixed(0)} KB 内容（总计{" "}
                        {(preview.size / 1024).toFixed(1)} KB）。
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })()
      ) : activeSurface.kind === "terminal" ? (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--terminal-bg)]">
          {/* Terminal sub-tab bar */}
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
            <div className="flex shrink-0 items-center gap-0.5">
              {currentTermId && (
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  onClick={async () => {
                    const term = workspaceTerminals.find(t => t.id === currentTermId);
                    if (!term) return;
                    const mod = await import("./TerminalPanel");
                    const { text } = mod.readTerminalExcerpt(term.id, 40);
                    if (!text) {
                      report("当前终端暂无可引用的输出内容");
                      return;
                    }
                    insertIntoComposer(mod.formatTerminalContextSnippet(term.title, term.cwd, text));
                  }}
                  title="引用终端选中内容（或最近 40 行输出）到对话输入框"
                >
                  <Quote className="h-3.5 w-3.5" />
                </Button>
              )}
              {onDockTerminalBottom && (
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  onClick={onDockTerminalBottom}
                  title="切换到底部宽终端面板"
                >
                  <PanelBottom className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>

          <div
            className="min-h-0 flex-1 overflow-hidden"
            onContextMenu={e => {
              if (!currentTermId) return;
              openContextMenu(e, [
                {
                  id: "quote-terminal",
                  label: "引用选中/最近输出到对话框",
                  icon: Quote,
                  onSelect: async () => {
                    const term = workspaceTerminals.find(t => t.id === currentTermId);
                    if (!term) return;
                    const mod = await import("./TerminalPanel");
                    const { text } = mod.readTerminalExcerpt(term.id, 40);
                    if (!text) {
                      report("当前终端暂无可引用的输出内容");
                      return;
                    }
                    insertIntoComposer(mod.formatTerminalContextSnippet(term.title, term.cwd, text));
                  },
                },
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
      ) : activeSurface.kind === "sidechat" ? (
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
          ) : activeSurface.kind === "files" ? (
            <div className="flex h-full flex-col gap-2">
              <div className="flex items-center justify-between gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5">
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
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    onClick={() => {
                      const currentDir = relPath
                        ? `${workspace.rootPath.replace(/\/+$/, "")}/${relPath.replace(/^\/+/, "")}`
                        : workspace.rootPath;
                      void revealInExplorer(currentDir, { openDirectory: true });
                    }}
                    title="在资源管理器中打开当前目录"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    onClick={() => void navigateDir(relPath)}
                    title="刷新目录"
                  >
                    <RefreshCw className={cn("h-3 w-3", loadingFiles && "animate-spin")} />
                  </Button>
                </div>
              </div>

              <div className="space-y-0.5">
                {entries.length === 0 ? (
                  <p className="py-8 text-center text-[12px] text-[var(--muted-foreground)]">空目录</p>
                ) : (
                  entries.map(entry => {
                    const absPath = `${workspace.rootPath.replace(/\/+$/, "")}/${entry.relativePath}`;
                    return (
                      <div
                        key={entry.relativePath}
                        onContextMenu={e => openFileEntryContextMenu(e, entry)}
                        className="group/file flex w-full items-center gap-1 rounded-lg px-2 py-1 text-left text-[12px] text-[var(--foreground)]/90 transition-colors hover:bg-[var(--sidebar-row-hover)]"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            entry.isDirectory
                              ? void navigateDir(entry.relativePath)
                              : void openFileAsTab(entry.relativePath, { isRelative: true })
                          }
                          className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left cursor-pointer"
                        >
                          {entry.isDirectory ? (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-[#51a2ff]/80" />
                          ) : (
                            <FileCode className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                          )}
                          <span className="min-w-0 flex-1 truncate font-mono-code text-[11.5px]">{entry.name}</span>
                        </button>
                        {!entry.isDirectory && (
                          <span className="shrink-0 font-mono-code text-[10px] text-[var(--muted-foreground)] group-hover/file:hidden">
                            {entry.size < 1024 ? `${entry.size}B` : `${(entry.size / 1024).toFixed(1)}K`}
                          </span>
                        )}
                        <button
                          type="button"
                          title={entry.isDirectory ? "在资源管理器中打开目录" : "在资源管理器中显示"}
                          aria-label={entry.isDirectory ? `在资源管理器中打开 ${entry.name}` : `在资源管理器中显示 ${entry.name}`}
                          onClick={e => {
                            e.stopPropagation();
                            void revealInExplorer(absPath, { openDirectory: entry.isDirectory });
                          }}
                          className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--muted-foreground)] hover:bg-[var(--surface-raised)] hover:text-[var(--foreground)] group-hover/file:inline-flex cursor-pointer"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : activeSurface.kind === "mcp" ? (
            <div className="space-y-4">
              {/* Verification status summary */}
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--foreground)]">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    <span>MCP 核验状态</span>
                  </span>
                  {session && (
                    <Button variant="outline" size="xs" disabled={auditing} onClick={() => void handleAuditMcp()}>
                      {auditing ? "核验中…" : "重新核验"}
                    </Button>
                  )}
                </div>
                <div className="mt-2">
                  {reportData ? (
                    <Badge
                      tone={
                        reportData.verificationStatus === "verified"
                          ? "success"
                          : reportData.verificationStatus === "unauthorized_detected"
                            ? "danger"
                            : "warning"
                      }
                    >
                      {reportData.verificationStatus === "verified"
                        ? "已通过白名单核验"
                        : reportData.verificationStatus === "unauthorized_detected"
                          ? "发现未授权配置"
                          : "未核验 / 进程未启动"}
                    </Badge>
                  ) : (
                    <p className="text-[11.5px] text-[var(--muted-foreground)]">
                      发送首条消息启动会话后自动执行启动前与运行态双层核验。
                    </p>
                  )}
                </div>
              </div>

              {/* Workspace MCP allowlist */}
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
                          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5"
                          onContextMenu={e =>
                            openContextMenu(e, [
                              ...(showService
                                ? [
                                    {
                                      id: "toggle-svc",
                                      label: canStop ? "停止本地服务" : "一键启动本地服务",
                                      icon: canStop ? Square : Play,
                                      onSelect: () => handleServiceAction(srv, canStop ? "stop" : "start"),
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
                                <Badge tone="neutral">{srv.transport}</Badge>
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
                              <div className="mt-0.5 truncate text-[11px] text-[var(--muted-foreground)]">
                                {srv.description || srv.url || srv.command || srv.transport}
                              </div>
                            </div>
                            <Switch
                              checked={enabled}
                              onChange={checked => void handleToggleWorkspaceMcp(srv.id, checked)}
                              label={`为工作区启用 ${srv.name}`}
                            />
                          </div>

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

              {reportData && reportData.discoveredServers.length > 0 && (
                <div>
                  <div className="mb-2 text-[11.5px] font-semibold text-[var(--foreground)]">Agent 实际发现</div>
                  <div className="space-y-2">
                    {reportData.discoveredServers.map(srv => (
                      <div
                        key={srv.name}
                        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5"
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
                                className="rounded border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 font-mono-code text-[10.5px] text-[var(--muted-foreground)]"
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
                  <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-[12px]">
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

                  <div className="space-y-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                    <div className="text-[11px] font-medium text-[var(--muted-foreground)]">API 端点</div>
                    <div className="break-all font-mono-code text-[11px] text-[var(--foreground)]">
                      {session.runtime.activeModelBaseUrl || "未启动"}
                    </div>
                    <div className="pt-1.5 text-[11px] font-medium text-[var(--muted-foreground)]">隔离配置目录</div>
                    <div className="break-all font-mono-code text-[11px] text-[var(--foreground)]/85">
                      {session.runtime.isolatedConfigDir || "首次发送时创建"}
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                    <div className="mb-2 text-[11.5px] font-medium text-[var(--foreground)]">本地 Token 统计</div>
                    <div className="grid grid-cols-3 gap-1.5 text-center">
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] py-1.5">
                        <div className="font-mono-code text-[12.5px] font-semibold">
                          {session.tokenUsage.inputTokens.toLocaleString()}
                        </div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">输入</div>
                      </div>
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] py-1.5">
                        <div className="font-mono-code text-[12.5px] font-semibold">
                          {session.tokenUsage.outputTokens.toLocaleString()}
                        </div>
                        <div className="text-[10px] text-[var(--muted-foreground)]">输出</div>
                      </div>
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] py-1.5">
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
