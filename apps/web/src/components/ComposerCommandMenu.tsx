import {
  BookOpen, Cpu, FileCode, GitFork, LoaderCircle, Network, Plus, RefreshCw, RotateCcw, Search,
  Sparkles, Split, Terminal, Wand2, type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { cn } from "../lib/cn";
import type { BuiltInSlashCommandId, ComposerCommandItem } from "../lib/composerCommands";

export interface ComposerCommandMenuProps {
  open: boolean;
  triggerKind: "slash" | "mention";
  items: ComposerCommandItem[];
  activeIndex: number;
  loading?: boolean;
  reloadingSkills?: boolean;
  onReloadSkills?: () => void;
  onActiveIndexChange: (index: number) => void;
  onSelect: (item: ComposerCommandItem) => void;
  onDismiss: () => void;
}

const builtinIcons: Record<BuiltInSlashCommandId, LucideIcon> = {
  btw: Split,
  side: Split,
  fork: GitFork,
  clear: RotateCcw,
  model: Cpu,
  agent: Sparkles,
  effort: Sparkles,
  mcp: Network,
  terminal: Terminal,
  new: Plus,
  find: Search,
  "reload-skills": RefreshCw,
};

const slashGroups = [
  { type: "builtin", label: "工作台指令" },
  { type: "skill", label: "Skill 指令" },
] as const;
const mentionGroups = [{ type: "file", label: "工作区文件" }] as const;

/** Place inside a positioned composer wrapper. The composer retains keyboard focus. */
export function ComposerCommandMenu({
  open, triggerKind, items, activeIndex, loading, reloadingSkills, onReloadSkills, onActiveIndexChange, onSelect, onDismiss,
}: ComposerCommandMenuProps) {
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const activeRowRef = useRef<HTMLButtonElement>(null);
  const activeItem = items[activeIndex];

  useLayoutEffect(() => {
    if (open) activeRowRef.current?.scrollIntoView({ block: "nearest" });
  }, [open, triggerKind, activeIndex, activeItem?.id]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const anchor = menuRef.current?.parentElement;
      if (anchor && event.target instanceof Node && !anchor.contains(event.target)) onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
        event.preventDefault();
        onDismiss();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onDismiss]);

  if (!open) return null;

  const groups = (triggerKind === "slash" ? slashGroups : mentionGroups).map(group => ({
    ...group,
    rows: items.map((item, index) => ({ item, index })).filter(({ item }) => item.type === group.type),
  })).filter(group => group.rows.length > 0);

  return (
    <div ref={menuRef} className="dropdown-glass absolute inset-x-0 bottom-full z-30 mb-2 flex flex-col overflow-hidden rounded-xl text-[var(--foreground)]">
      <div
        id={menuId}
        role="listbox"
        aria-label={triggerKind === "slash" ? "工作台和 Skill 指令" : "工作区文件"}
        aria-busy={loading}
        className="max-h-[min(19rem,45dvh)] overflow-y-auto overscroll-contain p-1.5"
      >
        {groups.map(group => (
          <div key={group.type} role="group" aria-labelledby={`${menuId}-${group.type}`} className="not-first:mt-1 not-first:border-t not-first:border-[var(--border)] not-first:pt-1">
            <div id={`${menuId}-${group.type}`} className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-[var(--muted-foreground)]">
              <span>{group.label}</span>
              {group.type === "skill" && onReloadSkills && (
                <button
                  type="button"
                  disabled={reloadingSkills}
                  onMouseDown={event => event.preventDefault()}
                  onClick={onReloadSkills}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-normal text-[var(--muted-foreground)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)] disabled:opacity-50 cursor-pointer"
                  title="重新扫描并热重载 Skill"
                >
                  <RefreshCw className={cn("h-2.5 w-2.5", reloadingSkills && "animate-spin")} />
                  <span>{reloadingSkills ? "刷新中…" : "刷新"}</span>
                </button>
              )}
            </div>
            {group.rows.map(({ item, index }) => {
              const active = index === activeIndex;
              const Icon = item.type === "builtin" ? builtinIcons[item.command]
                : item.type === "file" ? FileCode
                : item.skill.source === "workspace" ? BookOpen : Wand2;
              const label = item.type === "file" ? item.path : item.trigger;
              const usage = item.type === "builtin" ? item.usage.slice(item.trigger.length).trim() : "";

              return (
                <button
                  key={item.id}
                  ref={active ? activeRowRef : undefined}
                  id={`${menuId}-option-${index}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  tabIndex={-1}
                  onMouseDown={event => event.preventDefault()}
                  onPointerMove={event => {
                    if (!active && event.pointerType !== "touch") onActiveIndexChange(index);
                  }}
                  onClick={() => onSelect(item)}
                  className={cn(
                    "flex w-full cursor-pointer items-start gap-2 rounded-lg px-2.5 py-1.5 text-left outline-none",
                    active ? "bg-[var(--sidebar-row-active)]" : "hover:bg-[var(--sidebar-row-hover)]",
                  )}
                >
                  <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-[var(--muted-foreground)]" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-1.5 truncate font-mono-code text-[12px] font-medium" title={label}>
                      <span className="min-w-0 truncate">{label}</span>
                      {usage && <span className="shrink-0 text-[11px] font-normal text-[var(--muted-foreground)]">{usage}</span>}
                    </span>
                    {item.type !== "file" && item.description && (
                      <span className="block truncate text-[11px] text-[var(--muted-foreground)]">{item.description}</span>
                    )}
                  </span>
                  {item.type !== "file" && item.badge && (
                    <span className={cn(
                      "mt-0.5 shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] leading-none",
                      item.type === "builtin"
                        ? "border-[var(--accent)]/25 bg-[var(--accent)]/10 text-[var(--accent)] dark:text-[#7db1ff]"
                        : "border-[var(--border-strong)] bg-[var(--surface-raised)] text-[var(--muted-foreground)]",
                    )}>
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {loading ? (
        <div role="status" className="flex items-center gap-2 px-4 pb-2 text-[11px] text-[var(--muted-foreground)]">
          <LoaderCircle aria-hidden="true" className="size-3.5 motion-safe:animate-spin" /> 正在加载…
        </div>
      ) : groups.length === 0 && (
        <div role="status" className="px-4 pb-2 text-[12px] text-[var(--muted-foreground)]">
          {triggerKind === "slash" ? "没有匹配的指令" : "没有匹配的文件"}
        </div>
      )}
      <div className="border-t border-[var(--border)] px-4 py-1.5 text-[10.5px] text-[var(--muted-foreground)]">
        ↑↓ 选择 · Enter/Tab 确认 · Esc 关闭
      </div>
    </div>
  );
}
