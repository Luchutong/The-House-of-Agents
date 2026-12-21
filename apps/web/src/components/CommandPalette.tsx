import {
  Bot,
  Cpu,
  FolderOpen,
  MonitorCog,
  Moon,
  Network,
  Palette,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Split,
  Sun,
  TerminalSquare,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import type { Session, Workspace } from "@hoa/contracts";
import { cn } from "../lib/cn";
import { agentName, type RightTab, type SettingsTab } from "../state";

interface PaletteItem {
  id: string;
  group: "动作" | "会话" | "工作区";
  title: string;
  subtitle?: string;
  keywords: string;
  shortcut?: string;
  icon: ComponentType<{ className?: string }>;
  dotTone?: "running" | "error" | "unread" | "idle";
  onSelect: () => void;
}

export function CommandPalette({
  open,
  onClose,
  workspaces,
  sessions,
  activeWorkspace,
  activeSession,
  theme,
  onSelectSession,
  onSelectWorkspace,
  onCreateSession,
  onCreateWorkspace,
  onOpenSettings,
  onOpenRightPanel,
  onOpenSideChat,
  onToggleTheme,
  onCheckAgentUpdates,
}: {
  open: boolean;
  onClose: () => void;
  workspaces: ReadonlyArray<Workspace>;
  sessions: ReadonlyArray<Session>;
  activeWorkspace?: Workspace;
  activeSession?: Session;
  theme: "dark" | "light";
  onSelectSession: (workspaceId: string, sessionId: string) => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onCreateSession: (workspace: Workspace) => void;
  onCreateWorkspace: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onOpenRightPanel: (tab: RightTab) => void;
  onOpenSideChat: () => void;
  onToggleTheme: () => void;
  onCheckAgentUpdates: () => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previous = document.activeElement;
    setQuery("");
    setActiveIndex(0);
    dialog.showModal();
    inputRef.current?.focus();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);

  const workspaceMap = useMemo(() => new Map(workspaces.map(w => [w.id, w])), [workspaces]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [];
    if (activeWorkspace) {
      actions.push({
        id: "act:new-session",
        group: "动作",
        title: `在「${activeWorkspace.name}」新建会话`,
        subtitle: activeWorkspace.rootPath,
        keywords: "new session 新建会话 聊天",
        icon: Plus,
        onSelect: () => onCreateSession(activeWorkspace),
      });
    }
    actions.push(
      {
        id: "act:new-workspace",
        group: "动作",
        title: "新建工作区",
        subtitle: "选择本地或 WSL 目录作为独立题解/项目工作区",
        keywords: "new workspace 新建工作区 目录",
        icon: FolderOpen,
        onSelect: onCreateWorkspace,
      },
      {
        id: "act:open-terminal",
        group: "动作",
        title: "打开右侧终端",
        subtitle: "切换到工作区交互终端",
        keywords: "terminal shell bash 终端",
        shortcut: "Ctrl+`",
        icon: TerminalSquare,
        onSelect: () => onOpenRightPanel("terminal"),
      },
      {
        id: "act:open-files",
        group: "动作",
        title: "打开文件浏览器",
        subtitle: "查看或预览当前工作区文件",
        keywords: "files explorer 文件 浏览器",
        icon: FolderOpen,
        onSelect: () => onOpenRightPanel("files"),
      },
      {
        id: "act:open-mcp",
        group: "动作",
        title: "查看当前会话 MCP 策略",
        keywords: "mcp tools 策略 白名单",
        icon: Network,
        onSelect: () => onOpenRightPanel("mcp"),
      },
    );
    if (activeSession) {
      actions.push({
        id: "act:sidechat",
        group: "动作",
        title: "发起 /btw 并发侧边提问",
        subtitle: "不打断当前主会话，在右侧开分支提问",
        keywords: "btw side chat fork 并发 侧边",
        icon: Split,
        onSelect: onOpenSideChat,
      });
    }
    actions.push(
      {
        id: "act:check-agent-updates",
        group: "动作",
        title: "检查 Agent CLI 更新（Claude Code / Codex）",
        subtitle: "按需检查最新版本并进入运行环境管理",
        keywords: "agent update upgrade claude codex cli 更新 升级",
        icon: RefreshCw,
        onSelect: onCheckAgentUpdates,
      },
      {
        id: "act:toggle-theme",
        group: "动作",
        title: theme === "dark" ? "切换为浅色主题" : "切换为深色主题",
        keywords: "theme dark light 主题 浅色 深色",
        icon: theme === "dark" ? Sun : Moon,
        onSelect: onToggleTheme,
      },
      {
        id: "act:settings-models",
        group: "动作",
        title: "打开设置 · 模型连接",
        keywords: "settings models api key 设置 模型",
        shortcut: "Ctrl+,",
        icon: Cpu,
        onSelect: () => onOpenSettings("models"),
      },
      {
        id: "act:settings-mcp",
        group: "动作",
        title: "打开设置 · MCP 资源库",
        keywords: "settings mcp servers 设置 资源库",
        icon: Network,
        onSelect: () => onOpenSettings("mcp"),
      },
      {
        id: "act:settings-appearance",
        group: "动作",
        title: "打开设置 · 外观、字体与通知",
        keywords: "settings appearance theme font notification 设置 外观 主题 通知 音效",
        icon: Palette,
        onSelect: () => onOpenSettings("appearance"),
      },
      {
        id: "act:settings-env",
        group: "动作",
        title: "打开设置 · 运行环境与 Agent CLI",
        keywords: "settings environment wsl cli agent 设置 运行环境",
        icon: MonitorCog,
        onSelect: () => onOpenSettings("environment"),
      },
    );

    const sessionItems: PaletteItem[] = [...sessions]
      .filter(s => !s.isSideChat)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map(s => {
        const ws = workspaceMap.get(s.workspaceId);
        return {
          id: `sess:${s.id}`,
          group: "会话",
          title: s.title,
          subtitle: `${ws?.name ?? "工作区"} · ${agentName(s.agentType)}`,
          keywords: `${s.title} ${ws?.name ?? ""} ${s.agentType} ${agentName(s.agentType)}`,
          icon: Bot,
          dotTone: s.status === "running" ? "running" : s.status === "error" ? "error" : s.hasUnread ? "unread" : "idle",
          onSelect: () => onSelectSession(s.workspaceId, s.id),
        };
      });

    const workspaceItems: PaletteItem[] = workspaces
      .filter(w => !w.archived)
      .map(w => ({
        id: `ws:${w.id}`,
        group: "工作区",
        title: w.name,
        subtitle: w.rootPath,
        keywords: `${w.name} ${w.rootPath}`,
        icon: FolderOpen,
        onSelect: () => onSelectWorkspace(w.id),
      }));

    return [...actions, ...sessionItems, ...workspaceItems];
  }, [
    activeWorkspace,
    activeSession,
    workspaces,
    sessions,
    workspaceMap,
    theme,
    onCreateSession,
    onCreateWorkspace,
    onOpenRightPanel,
    onOpenSideChat,
    onCheckAgentUpdates,
    onToggleTheme,
    onOpenSettings,
    onSelectSession,
    onSelectWorkspace,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems.slice(0, 28);
    const terms = q.split(/\s+/).filter(Boolean);
    return allItems
      .filter(item => {
        const hay = `${item.title} ${item.subtitle ?? ""} ${item.keywords}`.toLowerCase();
        return terms.every(term => hay.includes(term));
      })
      .slice(0, 40);
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-label="全局命令面板"
      className="fixed inset-x-0 top-[12vh] bottom-auto mx-auto my-0 max-h-[80vh] w-[calc(100%_-_2rem)] max-w-[580px] overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--canvas)] shadow-2xl backdrop:bg-black/55 backdrop:backdrop-blur-[2px]"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
      }}
    >
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || filtered.length === 0) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActiveIndex(index => (index + step + filtered.length) % filtered.length);
              } else if (event.key === "Enter") {
                const item = filtered[activeIndex];
                if (!item) return;
                event.preventDefault();
                onClose();
                item.onSelect();
              }
            }}
            placeholder="搜索会话、工作区或输入动作（如：更新、终端、新建、主题、通知）…"
            className="w-full bg-transparent text-[13px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface-hover)] hover:text-[var(--foreground)]"
            title="关闭 (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-[12px] text-[var(--muted-foreground)]">
              没有匹配「{query}」的会话或命令
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const prevGroup = idx > 0 ? filtered[idx - 1]?.group : null;
              const showGroup = item.group !== prevGroup;
              const active = idx === activeIndex;
              return (
                <div key={item.id}>
                  {showGroup && (
                    <div className="px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      onClose();
                      item.onSelect();
                    }}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                      active ? "bg-[var(--accent-soft)] text-[var(--foreground)]" : "text-[var(--foreground)] hover:bg-[var(--surface-hover)]",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[12.5px] font-medium">{item.title}</span>
                        {item.dotTone === "running" && (
                          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-400" title="运行中" />
                        )}
                        {item.dotTone === "error" && (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-rose-400" title="错误" />
                        )}
                        {item.dotTone === "unread" && (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" title="未读" />
                        )}
                      </div>
                      {item.subtitle && (
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">{item.subtitle}</div>
                      )}
                    </div>
                    {item.shortcut && (
                      <kbd className="shrink-0 rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--muted-foreground)]">
                        {item.shortcut}
                      </kbd>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface)]/60 px-3.5 py-1.5 text-[10.5px] text-[var(--muted-foreground)]">
          <div className="flex items-center gap-3">
            <span>↑↓ 选择</span>
            <span>Enter 执行</span>
            <span>Esc 关闭</span>
          </div>
          <span className="inline-flex items-center gap-1">
            <Settings className="h-3 w-3" />
            Ctrl+, 设置
          </span>
        </div>
    </dialog>
  );
}
