import { AtSign, Bookmark, BookmarkPlus, Network, RefreshCw, ShieldCheck, ShieldOff, Slash } from "lucide-react";
import type {
  ApprovalMode,
  McpServerDef,
  McpServiceRuntime,
  WorkspaceMcpPolicy,
} from "@hoa/contracts";
import { cn } from "../lib/cn";
import { Badge, Switch } from "./ui/primitives";

const APPROVAL_OPTIONS: ReadonlyArray<{
  mode: ApprovalMode;
  label: string;
  desc: string;
}> = [
  { mode: "auto", label: "跳过权限", desc: "全自动执行命令与工具（比赛默认）" },
  { mode: "auto-edits", label: "自动编辑", desc: "自动放行文件修改，高危命令需确认" },
  { mode: "manual", label: "逐项审批", desc: "每次工具调用均等待人工确认" },
];

export function ComposerToolsPopover({
  approvalMode,
  skillsCount,
  reloadingSkills,
  hasDraft,
  stashCount,
  mcpServers,
  mcpServices,
  policies,
  effectiveMcpIds,
  onInsertSlash,
  onReloadSkills,
  onInsertMention,
  onStashDraft,
  onToggleStashDrawer,
  onSelectApprovalMode,
  onToggleMcp,
  onOpenMcpLibrary,
}: {
  approvalMode: ApprovalMode;
  skillsCount: number;
  reloadingSkills: boolean;
  hasDraft: boolean;
  stashCount: number;
  mcpServers: McpServerDef[];
  mcpServices: McpServiceRuntime[];
  policies: WorkspaceMcpPolicy[];
  effectiveMcpIds: ReadonlySet<string>;
  onInsertSlash: () => void;
  onReloadSkills: () => void;
  onInsertMention: () => void;
  onStashDraft: () => void;
  onToggleStashDrawer: () => void;
  onSelectApprovalMode: (mode: ApprovalMode) => void;
  onToggleMcp: (serverId: string, nextEnabled: boolean, outsideAllowlist: boolean) => void;
  onOpenMcpLibrary: () => void;
}) {
  const activeApprovalIdx = Math.max(
    0,
    APPROVAL_OPTIONS.findIndex(item => item.mode === approvalMode),
  );
  const activeApprovalMeta = APPROVAL_OPTIONS[activeApprovalIdx] ?? APPROVAL_OPTIONS[0]!;

  return (
    <div
      role="dialog"
      aria-label="工具、MCP 与权限设置"
      className="dropdown-glass hoa-popover-in absolute bottom-9 left-0 z-30 w-[332px] max-w-[calc(100vw-2rem)] rounded-2xl p-2"
    >
      {/* Compact quick actions */}
      <div className="grid grid-cols-3 gap-1">
        <div className="flex flex-col rounded-xl border border-[var(--border)] bg-[var(--surface)]/75">
          <div className="flex items-start justify-between gap-1 px-2.5 pt-2">
            <button
              type="button"
              onClick={onInsertSlash}
              className="flex min-w-0 flex-1 flex-col items-start pb-2 text-left transition-colors hover:opacity-80 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--foreground)]">
                <Slash className="h-3 w-3 text-[var(--muted-foreground)]" />
                <span>指令</span>
              </span>
              <span className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                {skillsCount > 0 ? `${skillsCount} Skill` : "内置命令"}
              </span>
            </button>
            <button
              type="button"
              disabled={reloadingSkills}
              onClick={onReloadSkills}
              title="重新扫描磁盘并热重载 Skill (/reload-skills)"
              className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={cn("h-3 w-3", reloadingSkills && "animate-spin")} />
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={onInsertMention}
          className="flex flex-col items-start rounded-xl border border-[var(--border)] bg-[var(--surface)]/75 px-2.5 py-2 text-left transition-colors hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
        >
          <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--foreground)]">
            <AtSign className="h-3 w-3 text-[var(--muted-foreground)]" />
            <span>引用文件</span>
          </span>
          <span className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">工作区路径</span>
        </button>

        {hasDraft ? (
          <button
            type="button"
            onClick={onStashDraft}
            className="flex flex-col items-start rounded-xl border border-[var(--border)] bg-[var(--surface)]/75 px-2.5 py-2 text-left transition-colors hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
          >
            <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--foreground)]">
              <BookmarkPlus className="h-3 w-3 text-[var(--muted-foreground)]" />
              <span>暂存草稿</span>
            </span>
            <span className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">Alt+S</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={stashCount === 0}
            onClick={onToggleStashDrawer}
            className={cn(
              "flex flex-col items-start rounded-xl border border-[var(--border)] bg-[var(--surface)]/75 px-2.5 py-2 text-left transition-colors",
              stashCount > 0
                ? "hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
                : "opacity-45 cursor-not-allowed",
            )}
          >
            <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--foreground)]">
              <Bookmark className="h-3 w-3 text-[var(--muted-foreground)]" />
              <span>草稿箱</span>
            </span>
            <span className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
              {stashCount > 0 ? `${stashCount} 条暂存` : "暂无暂存"}
            </span>
          </button>
        )}
      </div>

      {/* Approval / Permission mode segmented slider */}
      <div className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]/65 p-2">
        <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
          <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-[var(--foreground)]">
            {approvalMode === "auto" ? (
              <ShieldOff className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
            )}
            <span>权限审批</span>
          </span>
          <span className="truncate text-[10px] text-[var(--muted-foreground)]">{activeApprovalMeta.label}</span>
        </div>

        <div className="relative grid grid-cols-3 rounded-lg border border-[var(--border)] bg-[var(--input-bg)]/80 p-0.5">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md bg-[var(--surface)] shadow-xs transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{ transform: `translateX(${activeApprovalIdx * 100}%)` }}
          />
          {APPROVAL_OPTIONS.map(opt => {
            const active = approvalMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                onClick={() => {
                  if (!active) onSelectApprovalMode(opt.mode);
                }}
                className={cn(
                  "relative z-10 h-6 rounded-md text-[11px] font-medium transition-colors cursor-pointer",
                  active
                    ? opt.mode === "auto"
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-[var(--foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 px-0.5 text-[10px] text-[var(--muted-foreground)]">{activeApprovalMeta.desc}</p>
      </div>

      {/* Session MCP toggles */}
      <div className="mt-2 border-t border-[var(--border)]/70 pt-2">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--foreground)]">
            <Network className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <span>本会话 MCP</span>
            <span className="rounded-full bg-[var(--input-bg)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--muted-foreground)]">
              {effectiveMcpIds.size}
            </span>
          </span>
          <button
            type="button"
            onClick={onOpenMcpLibrary}
            className="text-[11px] text-[var(--accent)] hover:underline dark:text-[#7db1ff] cursor-pointer"
          >
            资源库
          </button>
        </div>

        <div className="max-h-48 space-y-1 overflow-y-auto pr-0.5">
          {mcpServers.length === 0 ? (
            <p className="py-3 text-center text-[11px] text-[var(--muted-foreground)]">
              全局资源库暂无 MCP 服务
            </p>
          ) : (
            mcpServers.map(srv => {
              const policy = policies.find(p => p.mcpServerId === srv.id);
              const enabled = effectiveMcpIds.has(srv.id);
              const outsideAllowlist = !policy?.allowed;
              const svc = mcpServices.find(s => s.mcpServerId === srv.id);
              return (
                <div
                  key={srv.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]/80 px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--foreground)]">
                      <span className="truncate font-mono-code">{srv.name}</span>
                      {outsideAllowlist && <Badge tone="warning">临时授权</Badge>}
                      {svc?.status === "running" && <Badge tone="success">运行中</Badge>}
                    </div>
                    {srv.description && (
                      <p className="truncate text-[10.5px] text-[var(--muted-foreground)]">{srv.description}</p>
                    )}
                  </div>
                  <Switch
                    checked={enabled}
                    onChange={checked => onToggleMcp(srv.id, checked, outsideAllowlist)}
                    label={`切换 ${srv.name}`}
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
