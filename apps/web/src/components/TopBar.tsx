import {
  ChevronRight,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sun,
  TerminalSquare,
} from "lucide-react";
import { agentName, useWorkbench } from "../state";
import { cn } from "../lib/cn";
import { Button, HoaBrandMark, StatusDot } from "./ui/primitives";

interface TopBarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  rightOpen: boolean;
  onToggleRight: () => void;
  terminalOpen: boolean;
  onToggleTerminal: () => void;
  onOpenApprovals: () => void;
  onOpenCommandPalette: () => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
}

export function TopBar({
  sidebarOpen,
  onToggleSidebar,
  rightOpen,
  onToggleRight,
  terminalOpen,
  onToggleTerminal,
  onOpenApprovals,
  onOpenCommandPalette,
  theme,
  onToggleTheme,
}: TopBarProps) {
  const { data, online, workspace, session, settings } = useWorkbench();
  const env = data.environment;
  const pendingCount = data.pendingApprovals.length;
  const hasWco = Boolean(window.hoaDesktop?.hasTitleBarOverlay);

  return (
    <header
      className={cn(
        "titlebar-drag flex h-[42px] shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--chrome)] px-2.5",
        hasWco && "pr-[142px]",
      )}
    >
      {/* Left: sidebar toggle + brand + active workspace/session breadcrumb */}
      <div className="titlebar-no-drag flex min-w-0 items-center gap-1.5">
        <Button
          variant="ghost-muted"
          size="icon"
          onClick={onToggleSidebar}
          title={sidebarOpen ? "收起侧栏 (Ctrl+B)" : "展开侧栏 (Ctrl+B)"}
          className={cn(sidebarOpen && "text-[var(--foreground)]")}
        >
          <PanelLeft className="h-4 w-4" />
        </Button>

        <div className="flex items-center gap-2 pl-0.5 pr-1">
          <HoaBrandMark className="h-5 w-5 text-[var(--foreground)]" />
          <span className="text-[12.5px] font-semibold tracking-tight text-[var(--foreground)]">
            The House of Agents
          </span>
        </div>

        {workspace && (
          <div className="hidden min-w-0 items-center gap-1 text-[12px] text-[var(--muted-foreground)] sm:flex">
            <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-50" />
            <span className="max-w-[160px] truncate font-medium text-[var(--foreground)]">
              {workspace.name}
            </span>
            {session && (
              <>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-50" />
                <StatusDot status={session.status} />
                <span className="max-w-[180px] truncate">{session.title}</span>
                <span className="rounded bg-[var(--surface-raised)] px-1.5 py-0.5 font-mono-code text-[10.5px] text-[var(--muted-foreground)]">
                  {agentName(session.agentType)}
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Right: compact runtime telemetry, approval inbox, view toggles, settings */}
      <div className="titlebar-no-drag flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          title="打开全局命令面板 (Ctrl+K)"
          className="hidden items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--foreground)] cursor-pointer lg:inline-flex"
        >
          <Search className="h-3 w-3" />
          <span>快速跳转</span>
          <kbd className="rounded bg-[var(--canvas)] px-1 py-0.5 font-mono-code text-[9.5px] opacity-80">Ctrl+K</kbd>
        </button>

        <button
          type="button"
          onClick={() => settings("environment")}
          title="查看本机 WSL2 与 Agent 环境状态"
          className="hidden items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--foreground)] cursor-pointer md:inline-flex"
        >
          <span className={cn("h-1.5 w-1.5 rounded-full", online ? "bg-emerald-400" : "bg-rose-400")} />
          <span className="font-medium text-[var(--foreground)]">
            {env.isWsl ? `WSL2 · ${env.wslDistroName || "Linux"}` : env.platform}
          </span>
          <span className="opacity-35">|</span>
          <ShieldCheck className="h-3 w-3 text-emerald-400/90" />
          <span>仅本地</span>
        </button>

        <Button
          variant={pendingCount > 0 ? "warning" : "ghost-muted"}
          size="sm"
          onClick={onOpenApprovals}
          title="跨工作区人工审批队列"
          className="h-7 gap-1.5 px-2 text-[11.5px]"
        >
          <ShieldAlert className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">待审批</span>
          <span
            className={cn(
              "inline-flex min-w-[18px] items-center justify-center rounded-full px-1 font-mono-code text-[10.5px]",
              pendingCount > 0
                ? "bg-amber-400/20 text-amber-200"
                : "bg-[var(--surface-raised)] text-[var(--muted-foreground)]",
            )}
          >
            {pendingCount}
          </span>
        </Button>

        <div className="mx-0.5 h-3.5 w-px bg-[var(--border)]" />

        <Button
          variant="ghost-muted"
          size="icon"
          onClick={onToggleTerminal}
          title="切换右侧栏终端 (Ctrl+`)"
          className={cn(terminalOpen && "bg-[var(--surface-raised)] text-[var(--foreground)]")}
        >
          <TerminalSquare className="h-4 w-4" />
        </Button>

        <Button
          variant="ghost-muted"
          size="icon"
          onClick={onToggleRight}
          title="切换右侧工作区资源面板"
          className={cn(rightOpen && "bg-[var(--surface-raised)] text-[var(--foreground)]")}
        >
          <PanelRight className="h-4 w-4" />
        </Button>

        <Button
          variant="ghost-muted"
          size="icon"
          onClick={onToggleTheme}
          title={theme === "dark" ? "切换到浅色外观" : "切换到深色外观"}
        >
          {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </Button>

        <Button
          variant="ghost-muted"
          size="icon"
          onClick={() => settings("models")}
          title="全局设置 (Ctrl+,)"
        >
          <Settings className="h-4 w-4" />
        </Button>
      </div>
    </header>
  );
}
