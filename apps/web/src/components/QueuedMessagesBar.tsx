import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Clock3,
  Pencil,
  Trash2,
  Zap,
} from "lucide-react";
import { useState } from "react";
import type { QueuedSessionMessage } from "@hoa/contracts";
import { cn } from "../lib/cn";

const VISIBLE_QUEUE_ROWS = 3;

export function QueuedMessagesBar({
  items,
  isBusy,
  busyItemId,
  onMove,
  onEdit,
  onPromote,
  onDelete,
}: {
  items: ReadonlyArray<QueuedSessionMessage>;
  isBusy: boolean;
  busyItemId: string | null;
  onMove: (item: QueuedSessionMessage, direction: "up" | "down") => void;
  onEdit: (item: QueuedSessionMessage) => void;
  onPromote: (item: QueuedSessionMessage) => void;
  onDelete: (item: QueuedSessionMessage) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  if (items.length === 0) return null;

  const visibleItems = expanded ? items : items.slice(0, VISIBLE_QUEUE_ROWS);
  const hiddenCount = Math.max(0, items.length - visibleItems.length);

  return (
    <div
      className="mb-2 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]/95 shadow-sm"
      role="region"
      aria-label="待发送消息队列"
    >
      <div className="flex items-center justify-between border-b border-[var(--border)]/80 bg-[var(--surface-hover)]/40 px-3 py-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--foreground)]">
          <Clock3 className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>待发队列</span>
          <span className="rounded bg-[var(--surface-active)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--muted-foreground)]">
            {items.length}
          </span>
          <span className="hidden text-[10.5px] font-normal text-[var(--muted-foreground)] sm:inline">
            {isBusy ? "· 当前轮完成后自动顺序发送" : "· 已暂停自动发送，可手动立即发送或编辑"}
          </span>
        </div>
        {items.length > VISIBLE_QUEUE_ROWS && (
          <button
            type="button"
            onClick={() => setExpanded(v => !v)}
            className="text-[10.5px] text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
          >
            {expanded ? "收起" : `展开其余 ${hiddenCount} 条`}
          </button>
        )}
      </div>

      <div className="divide-y divide-[var(--border)]/60">
        {visibleItems.map((item, idx) => {
          const disabled = busyItemId !== null;
          const singleLine = item.content.replace(/\s+/g, " ").trim();
          return (
            <div
              key={item.id}
              className={cn(
                "group flex items-center gap-2 px-3 py-1.5 text-[12px] transition-colors hover:bg-[var(--surface-hover)]/50",
                busyItemId === item.id && "opacity-60",
              )}
            >
              <span className="w-4 shrink-0 text-center font-mono-code text-[10px] text-[var(--muted-foreground)]">
                {idx + 1}
              </span>
              <span className="min-w-0 flex-1 truncate text-[var(--foreground)]" title={item.content}>
                {singleLine}
              </span>

              <div className="flex shrink-0 items-center gap-0.5">
                {items.length > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={disabled || idx === 0}
                      onClick={() => onMove(item, "up")}
                      title="上移"
                      className="rounded p-1 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--foreground)] disabled:opacity-30"
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || idx === items.length - 1}
                      onClick={() => onMove(item, "down")}
                      title="下移"
                      className="rounded p-1 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--foreground)] disabled:opacity-30"
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}

                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onPromote(item)}
                  title={isBusy ? "中断当前轮并立即发送此消息" : "立即发送此消息"}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--accent)] transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--accent-soft)] disabled:opacity-40"
                >
                  {isBusy ? <Zap className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />}
                  <span>{isBusy ? "插队" : "发送"}</span>
                </button>

                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onEdit(item)}
                  title="回填到输入框编辑"
                  className="rounded p-1 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-active)] hover:text-[var(--foreground)] disabled:opacity-30"
                >
                  <Pencil className="h-3 w-3" />
                </button>

                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onDelete(item)}
                  title="移出队列"
                  className="rounded p-1 text-[var(--muted-foreground)] transition-colors hover:bg-rose-500/15 hover:text-rose-400 disabled:opacity-30"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
