import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Folder,
  FolderClosed,
  FolderPlus,
  GitFork,
  Layers,
  MessageSquare,
  MonitorCog,
  Network,
  Palette,
  Pencil,
  Plus,
  Power,
  RotateCcw,
  Search,
  Star,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { CompetitionGroup, Session, Workspace } from "@hoa/contracts";
import { api } from "../api/client";
import { cn } from "../lib/cn";
import { agentName, statusLabel, useWorkbench } from "../state";
import { Button, Input, Kbd, StatusDot } from "./ui/primitives";

function RenameInput({ value, label, onSave, onCancel }: {
  value: string;
  label: string;
  onSave: (value: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const finished = useRef(false);
  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const name = draft.trim();
    if (save && name && name !== value) onSave(name);
    else onCancel();
  };

  return (
    <Input
      autoFocus
      aria-label={label}
      value={draft}
      onFocus={e => e.currentTarget.select()}
      onChange={e => setDraft(e.target.value)}
      onClick={e => e.stopPropagation()}
      onContextMenu={e => e.stopPropagation()}
      onBlur={() => finish(true)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
        e.preventDefault();
        e.stopPropagation();
        finish(e.key === "Enter");
      }}
      className="h-6 min-w-0 flex-1 px-1.5 text-[12px] font-normal"
    />
  );
}

export function Sidebar() {
  const {
    data,
    workspace: activeWorkspace,
    session: activeSession,
    select,
    settings,
    createWorkspace,
    createSession,
    openContextMenu,
    openRightPanel,
    openSideChat,
    refresh,
    reloadDetails,
    report,
    confirm,
  } = useWorkbench();

  const [query, setQuery] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Set<string>>(() => new Set());
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [renameKey, setRenameKey] = useState<string | null>(null);
  const [width, setWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem("hoa-sidebar-width"));
    return Number.isFinite(raw) && raw >= 200 && raw <= 440 ? raw : 264;
  });
  const [resizing, setResizing] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    localStorage.setItem("hoa-sidebar-width", String(width));
  }, [width]);

  useEffect(() => () => dragCleanupRef.current?.(), []);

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
      const next = Math.min(440, Math.max(200, startWidth + (ev.clientX - startX)));
      setWidth(next);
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

  const toggleGroup = (id: string) =>
    setCollapsedGroups(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleWorkspace = (id: string) =>
    setCollapsedWorkspaces(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const normalizedQuery = query.trim().toLowerCase();

  const sessionsByWorkspace = useMemo(() => {
    const map = new Map<string, Session[]>();
    for (const s of data.sessions) {
      const list = map.get(s.workspaceId) ?? [];
      list.push(s);
      map.set(s.workspaceId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return map;
  }, [data.sessions]);

  const filteredWorkspaces = useMemo(() => {
    const active = data.workspaces.filter(w => !w.archived);
    const list = normalizedQuery
      ? active.filter(w => {
          if (w.name.toLowerCase().includes(normalizedQuery) || w.rootPath.toLowerCase().includes(normalizedQuery)) {
            return true;
          }
          return (sessionsByWorkspace.get(w.id) ?? []).some(s => s.title.toLowerCase().includes(normalizedQuery));
        })
      : active;
    return [...list].sort((a, b) => Number(b.starred) - Number(a.starred) || a.name.localeCompare(b.name));
  }, [data.workspaces, normalizedQuery, sessionsByWorkspace]);

  const activeGroups = useMemo(
    () => data.groups.filter(g => !g.archived).sort((a, b) => a.sortOrder - b.sortOrder),
    [data.groups],
  );

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = groupName.trim();
    if (!trimmed) return;
    try {
      await api.createGroup({ name: trimmed });
      setGroupName("");
      setCreatingGroup(false);
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const handleCloseWorkspace = async (w: Workspace) => {
    const runningSessions = (sessionsByWorkspace.get(w.id) ?? []).filter(
      s => s.runtime.processActive || s.status === "running" || s.status === "waiting_approval",
    );
    const openTerminals = data.terminals.filter(t => t.workspaceId === w.id && t.alive);
    const summary = `关闭「${w.name}」将停止 ${runningSessions.length} 个活动会话进程与 ${openTerminals.length} 个终端，并保留所有工作目录文件和对话历史。`;
    const ok = await confirm("关闭工作区并回收进程", summary, "确认关闭", true);
    if (!ok) return;
    try {
      await api.closeWorkspace(w.id);
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const handleToggleStar = async (w: Workspace) => {
    try {
      await api.updateWorkspace(w.id, { starred: !w.starred });
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const handleDeleteGroup = async (group: CompetitionGroup) => {
    const ok = await confirm(
      `删除分组「${group.name}」`,
      "分组内的工作区不会被删除，将移至未分组列表。",
      "删除分组",
      true,
    );
    if (!ok) return;
    try {
      await api.deleteGroup(group.id);
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const runAction = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (err) {
      report(err);
    }
  };

  const updateAndRefresh = (update: () => Promise<unknown>) => runAction(async () => {
    await update();
    await refresh();
  });

  const renameInput = (key: string, value: string, label: string, update: (value: string) => Promise<unknown>) => (
    <RenameInput
      key={key}
      value={value}
      label={label}
      onCancel={() => setRenameKey(null)}
      onSave={name => {
        setRenameKey(null);
        void updateAndRefresh(() => update(name));
      }}
    />
  );

  const handleDeleteWorkspace = async (w: Workspace) => {
    const ok = await confirm(
      `删除工作区「${w.name}」`,
      "将停止工作区进程并删除会话历史。工作目录中的文件会保留。",
      "删除工作区",
      true,
    );
    if (ok) await updateAndRefresh(() => api.deleteWorkspace(w.id));
  };

  const handleDeleteSession = async (s: Session) => {
    const ok = await confirm(`删除会话「${s.title}」`, "将永久删除此会话及其对话历史。", "删除会话", true);
    if (ok) await updateAndRefresh(() => api.deleteSession(s.id));
  };

  const renderWorkspace = (w: Workspace) => {
    const sessions = sessionsByWorkspace.get(w.id) ?? [];
    const collapsed = collapsedWorkspaces.has(w.id);
    const isSelectedWorkspace = activeWorkspace?.id === w.id;
    const hasActivity = sessions.some(s => s.status === "running" || s.status === "waiting_approval");
    const workspaceRenameKey = `workspace:${w.id}`;
    const selectWorkspace = () => select({ workspaceId: w.id, sessionId: sessions[0]?.id });

    return (
      <div key={w.id} className="mb-1">
        <div
          className={cn(
            "group flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12.5px] transition-colors cursor-pointer",
            isSelectedWorkspace && !activeSession
              ? "bg-[var(--sidebar-row-active)] text-[var(--sidebar-foreground)]"
              : "text-[var(--sidebar-foreground)]/90 hover:bg-[var(--sidebar-row-hover)]",
          )}
          onClick={selectWorkspace}
          onContextMenu={e => openContextMenu(e, [
            { id: "new-session", label: "新建会话", icon: Plus, onSelect: () => void createSession(w) },
            {
              id: "terminal", label: "打开右侧终端", icon: Terminal,
              onSelect: () => {
                selectWorkspace();
                openRightPanel("terminal");
              },
            },
            {
              id: "files", label: "查看文件与 MCP", icon: Folder,
              onSelect: () => {
                selectWorkspace();
                openRightPanel("files");
              },
            },
            { type: "separator", id: "sep-edit" },
            { id: "rename", label: "重命名工作区", icon: Pencil, onSelect: () => setRenameKey(workspaceRenameKey) },
            { id: "star", label: w.starred ? "取消收藏" : "收藏工作区", icon: Star, onSelect: () => handleToggleStar(w) },
            { id: "copy-path", label: "复制目录路径", icon: Copy, onSelect: () => runAction(() => navigator.clipboard.writeText(w.rootPath)) },
            { type: "separator", id: "sep-lifecycle" },
            w.isOpen
              ? { id: "close", label: "关闭工作区并回收进程", icon: Power, danger: true, onSelect: () => handleCloseWorkspace(w) }
              : { id: "reopen", label: "重新打开工作区", icon: Folder, onSelect: () => updateAndRefresh(() => api.openWorkspace(w.id)) },
            { id: "delete", label: "删除工作区", icon: Trash2, danger: true, onSelect: () => handleDeleteWorkspace(w) },
          ])}
        >
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              toggleWorkspace(w.id);
            }}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--sidebar-muted)] hover:text-[var(--sidebar-foreground)]"
            aria-label="折叠工作区"
          >
            {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>

          {w.isOpen ? (
            <Folder className={cn("h-3.5 w-3.5 shrink-0", hasActivity ? "text-emerald-400" : "text-[var(--sidebar-muted)]")} />
          ) : (
            <FolderClosed className="h-3.5 w-3.5 shrink-0 text-[var(--sidebar-muted)]/60" />
          )}

          {renameKey === workspaceRenameKey
            ? renameInput(workspaceRenameKey, w.name, "重命名工作区", name => api.updateWorkspace(w.id, { name }))
            : <span className="min-w-0 flex-1 truncate font-medium">{w.name}</span>}

          {w.overlappingWorkspaceIds.length > 0 && (
            <span title="与其他工作区共享或嵌套目录" className="text-amber-400">
              <AlertTriangle className="h-3 w-3" />
            </span>
          )}

          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                void createSession(w);
              }}
              title="新建会话"
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--sidebar-muted)] hover:bg-[var(--sidebar-row-active)] hover:text-[var(--sidebar-foreground)]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                void handleToggleStar(w);
              }}
              title={w.starred ? "取消收藏" : "收藏工作区"}
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--sidebar-muted)] hover:bg-[var(--sidebar-row-active)] hover:text-amber-400"
            >
              <Star className={cn("h-3 w-3", w.starred && "fill-amber-400 text-amber-400")} />
            </button>
            {w.isOpen && (
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  void handleCloseWorkspace(w);
                }}
                title="关闭工作区并回收进程"
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--sidebar-muted)] hover:bg-rose-500/15 hover:text-rose-400"
              >
                <Power className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {!collapsed && (
          <div className="ml-3.5 mt-0.5 space-y-0.5 border-l border-[var(--sidebar-border)] pl-2">
            {sessions.length === 0 ? (
              <button
                type="button"
                onClick={() => void createSession(w)}
                className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] text-[var(--sidebar-muted)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--sidebar-foreground)] cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>新建会话</span>
              </button>
            ) : (
              sessions.map(s => {
                const selected = activeSession?.id === s.id;
                const sessionRenameKey = `session:${s.id}`;
                if (renameKey === sessionRenameKey) {
                  return (
                    <div key={s.id} className="flex items-center gap-2 px-2 py-1">
                      <StatusDot status={s.status} />
                      {renameInput(sessionRenameKey, s.title, "重命名会话", title => api.updateSession(s.id, { title }))}
                    </div>
                  );
                }
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => select({ workspaceId: w.id, sessionId: s.id })}
                    onContextMenu={e => openContextMenu(e, [
                      { id: "btw", label: "并发侧边提问 (/btw)", icon: MessageSquare, onSelect: () => void openSideChat(undefined, s.id) },
                      {
                        id: "fork", label: "分支创建新会话 (/fork)", icon: GitFork,
                        onSelect: () => runAction(async () => {
                          const result = await api.forkSession(s.id, { isSideChat: false });
                          if ("conflict" in result) {
                            report(result.message);
                            return;
                          }
                          await refresh();
                          select({ workspaceId: result.session.workspaceId, sessionId: result.session.id });
                        }),
                      },
                      {
                        id: "clear", label: "重置上下文 (/clear)", icon: RotateCcw,
                        onSelect: () => runAction(async () => {
                          await api.clearSession(s.id);
                          await refresh();
                          reloadDetails();
                        }),
                      },
                      { type: "separator", id: "sep-edit" },
                      { id: "rename", label: "重命名会话", icon: Pencil, onSelect: () => setRenameKey(sessionRenameKey) },
                      ...(s.hasUnread ? [{
                        id: "mark-read", label: "标为已读", icon: Check,
                        onSelect: () => updateAndRefresh(() => api.updateSession(s.id, { hasUnread: false })),
                      }] : []),
                      { id: "copy-id", label: "复制会话 ID", icon: Copy, onSelect: () => runAction(() => navigator.clipboard.writeText(s.id)) },
                      { type: "separator", id: "sep-delete" },
                      { id: "delete", label: "删除会话", icon: Trash2, danger: true, onSelect: () => handleDeleteSession(s) },
                    ])}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors cursor-pointer",
                      selected
                        ? "bg-[var(--sidebar-row-active)] text-[var(--sidebar-foreground)] font-medium"
                        : "text-[var(--sidebar-muted)] hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--sidebar-foreground)]",
                    )}
                    title={`${s.title} · ${statusLabel[s.status]} · ${agentName(s.agentType)}`}
                  >
                    <StatusDot status={s.status} />
                    <span className="min-w-0 flex-1 truncate">{s.title}</span>
                    {s.isSideChat && (
                      <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-1.5 py-0.5 font-mono-code text-[9px] leading-none text-[var(--sidebar-muted)]">
                        BTW
                      </span>
                    )}
                    <span className="shrink-0 font-mono-code text-[10px] opacity-65">
                      {s.agentType === "codex" ? "CDX" : "CC"}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>
    );
  };

  const ungrouped = filteredWorkspaces.filter(w => !w.groupId || !activeGroups.some(g => g.id === w.groupId));

  return (
    <aside
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-r border-[var(--sidebar-border)] bg-[var(--sidebar)] text-[var(--sidebar-foreground)]"
    >
      {/* Right-edge T3 Code-style drag resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整左侧边栏宽度"
        title="拖动调整侧边栏宽度（双击恢复默认）"
        onMouseDown={startWidthResize}
        onDoubleClick={() => setWidth(264)}
        className={cn(
          "absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize transition-colors",
          resizing ? "bg-[var(--accent)]/60" : "bg-transparent hover:bg-[var(--accent)]/45",
        )}
      />
      {/* Top actions & search */}
      <div className="space-y-2 p-2.5">
        <div className="flex items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            className="h-8 flex-1 justify-start gap-2 border-[var(--sidebar-border)] bg-[var(--surface)] text-[12px]"
            onClick={() => createWorkspace()}
          >
            <FolderPlus className="h-3.5 w-3.5 text-[var(--sidebar-muted)]" />
            <span>打开 Linux 目录</span>
          </Button>
          <Button
            variant="ghost-muted"
            size="icon"
            className="h-8 w-8 border border-[var(--sidebar-border)] bg-[var(--surface)]"
            onClick={() => setCreatingGroup(v => !v)}
            title="新建比赛分组"
          >
            <Layers className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--sidebar-muted)]" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="筛选工作区或会话…"
            className="h-7 w-full rounded-lg border border-[var(--sidebar-border)] bg-[var(--surface)] pl-8 pr-2.5 text-[12px] text-[var(--sidebar-foreground)] placeholder:text-[var(--sidebar-muted)] outline-none focus:border-[var(--accent)]"
          />
        </div>

        {creatingGroup && (
          <form onSubmit={e => void handleCreateGroup(e)} className="flex items-center gap-1.5">
            <Input
              autoFocus
              value={groupName}
              onChange={e => setGroupName(e.target.value)}
              placeholder="比赛分组名称，如 CTF 2026"
              className="h-7 text-[12px]"
            />
            <Button type="submit" variant="default" size="xs" className="h-7 px-2.5">
              创建
            </Button>
          </form>
        )}
      </div>

      {/* Workspace & Group tree */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {activeGroups.map(group => {
          const members = filteredWorkspaces.filter(w => w.groupId === group.id);
          const collapsed = collapsedGroups.has(group.id);
          const groupRenameKey = `group:${group.id}`;
          return (
            <div key={group.id} className="mb-3">
              <div
                className="group flex items-center gap-1 px-1.5 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--sidebar-muted)]"
                onContextMenu={e => openContextMenu(e, [
                  { id: "new-workspace", label: "在此分组新建工作区", icon: FolderPlus, onSelect: () => createWorkspace(group.id) },
                  { id: "rename", label: "重命名分组", icon: Pencil, onSelect: () => setRenameKey(groupRenameKey) },
                  { type: "separator", id: "sep-delete" },
                  { id: "delete", label: "删除分组", icon: Trash2, danger: true, onSelect: () => handleDeleteGroup(group) },
                ])}
              >
                {renameKey === groupRenameKey
                  ? renameInput(groupRenameKey, group.name, "重命名分组", name => api.updateGroup(group.id, { name }))
                  : (
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.id)}
                      className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-[var(--sidebar-foreground)] cursor-pointer"
                    >
                      {collapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                      <span className="truncate">{group.name}</span>
                      <span className="font-mono-code text-[10px] opacity-60">{members.length}</span>
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => createWorkspace(group.id)}
                  title="在此分组下新建工作区"
                  className="rounded p-0.5 opacity-0 hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--sidebar-foreground)] group-hover:opacity-100"
                >
                  <Plus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteGroup(group)}
                  title="删除分组"
                  className="rounded p-0.5 opacity-0 hover:bg-rose-500/15 hover:text-rose-400 group-hover:opacity-100"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
              {!collapsed && <div className="mt-0.5">{members.map(renderWorkspace)}</div>}
            </div>
          );
        })}

        {ungrouped.length > 0 && (
          <div className="mb-2">
            {activeGroups.length > 0 && (
              <div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--sidebar-muted)]">
                工作区
              </div>
            )}
            {ungrouped.map(renderWorkspace)}
          </div>
        )}

        {filteredWorkspaces.length === 0 && (
          <div className="mt-6 rounded-xl border border-dashed border-[var(--sidebar-border)] px-3 py-5 text-center">
            <p className="text-[12px] text-[var(--sidebar-muted)]">
              {query ? "未匹配到工作区" : "还没有打开任何目录"}
            </p>
            {!query && (
              <Button
                variant="outline"
                size="xs"
                className="mt-2.5"
                onClick={() => createWorkspace()}
              >
                <Plus className="h-3 w-3" />
                <span>新建工作区</span>
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Footer resource links */}
      <div className="space-y-0.5 border-t border-[var(--sidebar-border)] p-2">
        <button
          type="button"
          onClick={() => settings("models")}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--sidebar-muted)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--sidebar-foreground)] cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Cpu className="h-3.5 w-3.5" />
            <span>模型连接</span>
          </span>
          <span className="font-mono-code text-[11px] opacity-75">{data.modelConnections.length}</span>
        </button>
        <button
          type="button"
          onClick={() => settings("mcp")}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--sidebar-muted)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--sidebar-foreground)] cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Network className="h-3.5 w-3.5" />
            <span>MCP 资源库</span>
          </span>
          <span className="font-mono-code text-[11px] opacity-75">{data.mcpServers.length}</span>
        </button>
        <button
          type="button"
          onClick={() => settings("appearance")}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--sidebar-muted)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--sidebar-foreground)] cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Palette className="h-3.5 w-3.5" />
            <span>外观与主题</span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => settings("environment")}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--sidebar-muted)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--sidebar-foreground)] cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <MonitorCog className="h-3.5 w-3.5" />
            <span>WSL2 与环境</span>
          </span>
          <Kbd>Ctrl K</Kbd>
        </button>
      </div>
    </aside>
  );
}
