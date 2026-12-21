import { Bookmark, CornerDownLeft, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn";
import type { PromptStashEntry } from "../lib/draftStash";

function formatShortRelative(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 96 ? `${flat.slice(0, 95)}…` : flat;
}

export function ComposerStashMenu({
  entries,
  onRestore,
  onDelete,
  onClose,
}: {
  entries: ReadonlyArray<PromptStashEntry>;
  onRestore: (entry: PromptStashEntry) => void;
  onDelete: (entry: PromptStashEntry) => void;
  onClose: () => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setActiveIndex(prev => (entries.length === 0 ? 0 : Math.min(prev, entries.length - 1)));
  }, [entries.length]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.focus();
    const onPointerDown = (event: MouseEvent) => {
      if (event.target instanceof Node && !root.contains(event.target)) onClose();
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
          return;
        }
        if (event.target !== event.currentTarget || entries.length === 0) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const step = event.key === "ArrowDown" ? 1 : -1;
          event.preventDefault();
          setActiveIndex(index => (index + step + entries.length) % entries.length);
          return;
        }
        const entry = entries[activeIndex];
        if (entry && (event.key === "Enter" || event.key === "Backspace")) {
          event.preventDefault();
          if (event.key === "Enter") onRestore(entry);
          else onDelete(entry);
        }
      }}
      role="dialog"
      aria-label="已暂存的草稿"
      className="mb-2 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-xl"
    >
      <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-1.5">
        <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--foreground)]">
          <Bookmark className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>暂存草稿 ({entries.length})</span>
          <span className="hidden text-[10.5px] font-normal text-[var(--muted-foreground)] sm:inline">
            · ↑/↓ 选择 · Enter 恢复（自动互换当前草稿） · Esc 关闭
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-hover)] hover:text-[var(--foreground)]"
          title="关闭"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {entries.length === 0 ? (
        <div className="px-3 py-5 text-center text-[11.5px] text-[var(--muted-foreground)]">
          暂无暂存草稿，按 Alt+S 可快速暂存当前输入内容
        </div>
      ) : (
        <div className="max-h-56 overflow-y-auto divide-y divide-[var(--border)]/50">
          {entries.map((entry, idx) => {
            const active = idx === activeIndex;
            return (
              <div
                key={entry.id}
                onMouseEnter={() => setActiveIndex(idx)}
                className={cn(
                  "flex items-center gap-2 px-3 py-2 text-[12px] transition-colors",
                  active ? "bg-[var(--accent-soft)]/70" : "hover:bg-[var(--surface-hover)]",
                )}
              >
                <button
                  type="button"
                  onClick={() => onRestore(entry)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="truncate text-[var(--foreground)]">{excerpt(entry.prompt)}</div>
                  <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-[var(--muted-foreground)]">
                    <span>{formatShortRelative(entry.createdAt)}</span>
                    {entry.sessionTitle && <span className="truncate">来自：{entry.sessionTitle}</span>}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onRestore(entry)}
                  title="恢复到输入框"
                  className="rounded p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface-active)] hover:text-[var(--foreground)]"
                >
                  <CornerDownLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(entry)}
                  title="删除暂存"
                  className="rounded p-1 text-[var(--muted-foreground)] hover:bg-rose-500/15 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
