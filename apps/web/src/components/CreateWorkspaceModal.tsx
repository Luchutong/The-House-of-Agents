import {
  ArrowUp,
  ChevronRight,
  Eye,
  EyeOff,
  Folder,
  FolderPlus,
  HardDrive,
  Home,
  RefreshCw,
  Search,
  Terminal,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { AgentType, FsBrowseResponse } from "@hoa/contracts";
import { api } from "../api/client";
import { cn } from "../lib/cn";
import { useWorkbench } from "../state";
import { Badge, Button, Input, ModalShell } from "./ui/primitives";

interface CreateWorkspaceModalProps {
  open: boolean;
  groupId?: string;
  onClose: () => void;
  onCreated: (workspaceId: string, sessionId: string) => void;
}

function basenameOf(linuxPath: string): string {
  const parts = linuxPath.split("/").filter(Boolean);
  return parts[parts.length - 1] || "workspace";
}

export function CreateWorkspaceModal({ open, groupId, onClose, onCreated }: CreateWorkspaceModalProps) {
  const { data, refresh, report } = useWorkbench();

  const [browse, setBrowse] = useState<FsBrowseResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState("");
  const [pathInput, setPathInput] = useState("");
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);

  // Inline mkdir inside WSL2
  const [creatingDir, setCreatingDir] = useState(false);
  const [newDirName, setNewDirName] = useState("");

  // Workspace settings
  const [wsName, setWsName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [wsAgent, setWsAgent] = useState<AgentType>("claude-code");
  const [wsModelId, setWsModelId] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const loadDir = async (targetPath = "", hidden = showHidden) => {
    setLoading(true);
    setBrowseError("");
    try {
      const res = await api.browseFs(targetPath, hidden);
      setBrowse(res);
      setPathInput(res.currentPath);
      setSelectedFolder(null);
      setFilter("");
      if (!nameEdited) setWsName(basenameOf(res.currentPath));
    } catch (err) {
      setBrowseError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setNameEdited(false);
    setCreatingDir(false);
    setNewDirName("");
    setWsAgent("claude-code");
    setWsModelId(data.modelConnections[0]?.id ?? "");
    void loadDir("", showHidden);
  }, [open]);

  const effectiveTargetPath = selectedFolder ?? browse?.currentPath ?? pathInput.trim();

  useEffect(() => {
    if (!nameEdited && effectiveTargetPath) {
      setWsName(basenameOf(effectiveTargetPath));
    }
  }, [effectiveTargetPath, nameEdited]);

  const breadcrumbs = useMemo(() => {
    const current = browse?.currentPath ?? "/";
    if (current === "/") return [{ label: "/", path: "/" }];
    const parts = current.split("/").filter(Boolean);
    const list = [{ label: "/", path: "/" }];
    let acc = "";
    for (const part of parts) {
      acc += "/" + part;
      list.push({ label: part, path: acc });
    }
    return list;
  }, [browse?.currentPath]);

  const filteredEntries = useMemo(() => {
    const list = browse?.entries ?? [];
    const q = filter.trim().toLowerCase();
    return q ? list.filter(e => e.name.toLowerCase().includes(q)) : list;
  }, [browse?.entries, filter]);

  const recentWorkspaceDirs = useMemo(() => {
    const seen = new Set<string>();
    const dirs: Array<{ label: string; path: string }> = [];
    for (const w of data.workspaces) {
      const parent = w.rootPath.includes("/") ? w.rootPath.slice(0, w.rootPath.lastIndexOf("/")) || "/" : "/";
      if (!seen.has(parent)) {
        seen.add(parent);
        dirs.push({ label: basenameOf(parent), path: parent });
      }
      if (dirs.length >= 4) break;
    }
    return dirs;
  }, [data.workspaces]);

  const handlePathSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void loadDir(pathInput.trim(), showHidden);
  };

  const handleCreateDir = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!browse || !newDirName.trim()) return;
    try {
      const created = await api.mkdirFs({ parentPath: browse.currentPath, name: newDirName.trim() });
      setNewDirName("");
      setCreatingDir(false);
      await loadDir(created.path, showHidden);
    } catch (err) {
      setBrowseError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenWorkspace = async () => {
    const targetPath = effectiveTargetPath.trim();
    const name = (wsName.trim() || basenameOf(targetPath)).trim();
    if (!targetPath || !name) return;
    setSubmitting(true);
    try {
      const created = await api.createWorkspace({
        name,
        rootPath: targetPath,
        createDirectoryIfMissing: true,
        groupId: groupId ?? null,
        defaultAgentType: wsAgent,
        defaultModelConnectionId: wsModelId || null,
        defaultApprovalMode: "auto",
      });
      const firstSess = await api.createSession({
        workspaceId: created.id,
        title: "会话 1",
        agentType: created.defaultAgentType,
        modelConnectionId: created.defaultModelConnectionId,
      });
      await refresh();
      onCreated(created.id, firstSess.id);
      onClose();
    } catch (err) {
      report(err);
    } finally {
      setSubmitting(false);
    }
  };

  const envLabel = data.environment.isWsl
    ? `WSL2 · ${data.environment.wslDistroName || "Linux"}`
    : `${data.environment.platform} 本地目录`;

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="添加 WSL2 / Linux 工作区"
      subtitle="直接在目标 Linux 文件系统中浏览或新建目录，无需初始化 Git 仓库"
      widthClass="max-w-3xl"
      bodyClassName="p-0 flex flex-col overflow-hidden"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1 truncate font-mono-code text-[11px] text-[var(--muted-foreground)]">
            目标路径：<span className="text-[var(--foreground)]">{effectiveTargetPath || "—"}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={!effectiveTargetPath || submitting}
              onClick={() => void handleOpenWorkspace()}
            >
              {submitting ? "正在打开…" : "打开此工作区"}
            </Button>
          </div>
        </div>
      }
    >
      {/* Top Linux path & action bar */}
      <div className="flex flex-col gap-2 border-b border-[var(--border)] bg-[var(--surface)]/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <Badge tone="accent" className="shrink-0">
            <Terminal className="h-3 w-3" />
            <span>{envLabel}</span>
          </Badge>
          <form onSubmit={handlePathSubmit} className="flex min-w-0 flex-1 items-center gap-1.5">
            <Input
              value={pathInput}
              onChange={e => setPathInput(e.target.value)}
              placeholder="/home/user/ctf 或 ~/work"
              className="h-7 flex-1 font-mono-code text-[12px]"
            />
            <Button type="submit" variant="secondary" size="xs" className="h-7 px-2.5">
              跳转
            </Button>
          </form>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            className="h-7 w-7"
            disabled={!browse?.parentPath || loading}
            onClick={() => browse?.parentPath && void loadDir(browse.parentPath, showHidden)}
            title="返回上级目录"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            className={cn("h-7 w-7", showHidden && "bg-[var(--sidebar-row-active)] text-[var(--foreground)]")}
            onClick={() => {
              const next = !showHidden;
              setShowHidden(next);
              void loadDir(browse?.currentPath ?? "", next);
            }}
            title={showHidden ? "隐藏点文件目录" : "显示隐藏目录"}
          >
            {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            className="h-7 w-7"
            onClick={() => void loadDir(browse?.currentPath ?? "", showHidden)}
            title="刷新目录"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </Button>
        </div>

        {/* Clickable breadcrumb trail */}
        <div className="flex items-center gap-0.5 overflow-x-auto text-[11.5px] text-[var(--muted-foreground)]">
          {breadcrumbs.map((crumb, idx) => (
            <div key={crumb.path} className="flex shrink-0 items-center">
              {idx > 0 && <ChevronRight className="h-3 w-3 opacity-45" />}
              <button
                type="button"
                onClick={() => void loadDir(crumb.path, showHidden)}
                className={cn(
                  "rounded px-1.5 py-0.5 font-mono-code transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)] cursor-pointer",
                  idx === breadcrumbs.length - 1 && "text-[var(--foreground)] font-medium",
                )}
              >
                {crumb.label}
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Main split: Left WSL shortcuts + Right directory list */}
      <div className="flex h-[300px] min-h-0 overflow-hidden">
        {/* Shortcuts rail */}
        <div className="w-44 shrink-0 space-y-3 overflow-y-auto border-r border-[var(--border)] bg-[var(--sidebar)]/70 p-2.5">
          <div>
            <div className="mb-1 px-1.5 text-[10.5px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
              快捷位置
            </div>
            <div className="space-y-0.5">
              {(browse?.shortcuts ?? []).map(sc => {
                const active = browse?.currentPath === sc.path;
                const Icon = sc.path === browse?.homePath ? Home : HardDrive;
                return (
                  <button
                    key={sc.path}
                    type="button"
                    onClick={() => void loadDir(sc.path, showHidden)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors cursor-pointer",
                      active
                        ? "bg-[var(--sidebar-row-active)] font-medium text-[var(--foreground)]"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)]",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{sc.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {recentWorkspaceDirs.length > 0 && (
            <div>
              <div className="mb-1 px-1.5 text-[10.5px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                常用目录
              </div>
              <div className="space-y-0.5">
                {recentWorkspaceDirs.map(dir => (
                  <button
                    key={dir.path}
                    type="button"
                    onClick={() => void loadDir(dir.path, showHidden)}
                    title={dir.path}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)] cursor-pointer"
                  >
                    <Folder className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate font-mono-code text-[11.5px]">{dir.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Directory browser pane */}
        <div className="flex min-w-0 flex-1 flex-col bg-[var(--canvas)]">
          {/* Sub-toolbar: filter + inline mkdir */}
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                value={filter}
                onChange={e => setFilter(e.target.value)}
                placeholder="筛选当前目录下的子文件夹…"
                className="h-7 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] pl-8 pr-2.5 text-[12px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] outline-none focus:border-[var(--accent)]"
              />
            </div>
            <Button variant="outline" size="xs" className="h-7" onClick={() => setCreatingDir(v => !v)}>
              <FolderPlus className="h-3.5 w-3.5" />
              <span>新建文件夹</span>
            </Button>
          </div>

          {creatingDir && (
            <form
              onSubmit={e => void handleCreateDir(e)}
              className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2"
            >
              <Input
                autoFocus
                value={newDirName}
                onChange={e => setNewDirName(e.target.value)}
                placeholder="输入新文件夹名称，如 pwn-challenge-01"
                className="h-7 flex-1 font-mono-code text-[12px]"
              />
              <Button type="submit" variant="default" size="xs" className="h-7 px-2.5">
                创建并进入
              </Button>
              <Button variant="ghost-muted" size="xs" className="h-7" onClick={() => setCreatingDir(false)}>
                取消
              </Button>
            </form>
          )}

          {browseError && (
            <div className="border-b border-rose-500/25 bg-rose-500/10 px-3 py-1.5 text-[11.5px] text-rose-300">
              {browseError}
            </div>
          )}

          {/* Folder rows */}
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {loading && !browse ? (
              <div className="flex h-full items-center justify-center text-[12px] text-[var(--muted-foreground)]">
                正在读取 WSL2 目录…
              </div>
            ) : filteredEntries.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 text-[12px] text-[var(--muted-foreground)]">
                <Folder className="h-5 w-5 opacity-45" />
                <span>{filter ? "没有匹配的子文件夹" : "当前目录下没有子文件夹，可直接打开此目录或新建文件夹"}</span>
              </div>
            ) : (
              <div className="space-y-0.5">
                {filteredEntries.map(entry => {
                  const isSelected = selectedFolder === entry.path;
                  return (
                    <div
                      key={entry.path}
                      onClick={() => setSelectedFolder(isSelected ? null : entry.path)}
                      onDoubleClick={() => void loadDir(entry.path, showHidden)}
                      className={cn(
                        "group flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors cursor-pointer select-none",
                        isSelected
                          ? "bg-[var(--accent)]/15 text-[var(--foreground)] ring-1 ring-[var(--accent)]/40"
                          : "text-[var(--foreground)]/90 hover:bg-[var(--sidebar-row-hover)]",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Folder
                          className={cn(
                            "h-4 w-4 shrink-0",
                            isSelected ? "text-[#51a2ff]" : "text-[var(--muted-foreground)]",
                          )}
                        />
                        <span className="truncate font-mono-code text-[12px]">{entry.name}</span>
                      </span>
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          void loadDir(entry.path, showHidden);
                        }}
                        className="rounded px-1.5 py-0.5 text-[11px] text-[var(--muted-foreground)] opacity-0 transition-opacity hover:bg-[var(--sidebar-row-active)] hover:text-[var(--foreground)] group-hover:opacity-100"
                      >
                        进入
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom workspace configuration strip */}
      <div className="grid grid-cols-3 gap-3 border-t border-[var(--border)] bg-[var(--surface)]/70 px-4 py-3">
        <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
          <span>工作区名称</span>
          <Input
            value={wsName}
            onChange={e => {
              setWsName(e.target.value);
              setNameEdited(true);
            }}
            placeholder="自动取目录名"
            className="h-8 text-[12px]"
          />
        </label>
        <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
          <span>默认 Agent</span>
          <select
            value={wsAgent}
            onChange={e => setWsAgent(e.target.value as AgentType)}
            className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2 text-[12px] text-[var(--foreground)] outline-none"
          >
            <option value="claude-code">Claude Code</option>
            <option value="codex">Codex</option>
          </select>
        </label>
        <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
          <span>默认模型连接</span>
          <select
            value={wsModelId}
            onChange={e => setWsModelId(e.target.value)}
            className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2 text-[12px] text-[var(--foreground)] outline-none"
          >
            <option value="">暂不指定</option>
            {data.modelConnections.map(m => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.modelId})
              </option>
            ))}
          </select>
        </label>
      </div>
    </ModalShell>
  );
}
