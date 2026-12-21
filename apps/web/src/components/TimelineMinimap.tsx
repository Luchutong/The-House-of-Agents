import type { SessionMessage } from "@hoa/contracts";
import { ChevronDown, ChevronUp, Search } from "lucide-react";
import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type MutableRefObject, type PointerEvent, type RefObject,
} from "react";
import { cn } from "../lib/cn";
import { Button } from "./ui/primitives";

export interface TimelineMinimapProps {
  messages: ReadonlyArray<SessionMessage>;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  messageElementsRef: MutableRefObject<Map<string, HTMLElement>>;
  highlightedMessageIds?: ReadonlySet<string>;
  onJumpToMessage: (messageId: string) => void;
  onOpenSearch?: () => void;
}

interface Turn {
  messageId: string;
  prompt: string;
  reply: string;
  createdAt: string;
  matchesSearch: boolean;
}

const tickScales = ["scale-x-100", "scale-x-[0.72]", "scale-x-[0.5]", "scale-x-[0.38]"] as const;
const timestampFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
});

function plainExcerpt(markdown: string, maxLength: number) {
  const plain = markdown
    .replace(/^\s{0,3}(?:`{3,}|~{3,})[^\n]*$/gm, "")
    .replace(/!?\[([^\]]*)\](?:\([^\n)]*\)|\[[^\]]*\])/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*{1,3}|_{1,3}|~~|`{1,2})(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > maxLength ? `${plain.slice(0, maxLength).trimEnd()}…` : plain;
}

/** Render as an overlay in the positioned wrapper around the conversation scroller. */
export function TimelineMinimap({
  messages, scrollContainerRef, messageElementsRef, highlightedMessageIds, onJumpToMessage, onOpenSearch,
}: TimelineMinimapProps) {
  const turns = useMemo(() => {
    const items: Turn[] = [];
    let current: Turn | undefined;
    for (const message of messages) {
      const matchesSearch = highlightedMessageIds?.has(message.id) ?? false;
      if (message.role === "user") {
        current = { messageId: message.id, prompt: message.content, reply: "", createdAt: message.createdAt, matchesSearch };
        items.push(current);
      } else if (message.role === "assistant" && current) {
        if (message.content.trim()) current.reply = message.content;
        if (matchesSearch) current.matchesSearch = true;
      }
    }
    return items;
  }, [messages, highlightedMessageIds]);

  const previewId = useId();
  const navRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const ticksRef = useRef(new Map<string, HTMLButtonElement>());
  const turnsRef = useRef(turns);
  const scheduleMeasureRef = useRef<(() => void) | null>(null);
  const dragRef = useRef<{ pointerId: number; messageId: string } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const visible = turns.length >= 2 || (turns.length > 0 && Boolean(highlightedMessageIds?.size));
  const activeIndex = Math.max(0, turns.findIndex(turn => turn.messageId === activeId));
  const previewIndex = turns.findIndex(turn => turn.messageId === (hoveredId ?? focusedId));
  const preview = turns[previewIndex];
  const tabStopId = turns.some(turn => turn.messageId === focusedId) ? focusedId : turns[activeIndex]?.messageId;

  useLayoutEffect(() => {
    turnsRef.current = turns;
    scheduleMeasureRef.current?.();
  }, [turns]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!visible || !container) return;

    let frame: number | null = null;
    const measure = () => {
      frame = null;
      const bounds = container.getBoundingClientRect();
      const anchor = bounds.top + bounds.height * 0.25;
      const atBottom = container.scrollHeight > container.clientHeight &&
        container.scrollHeight - container.scrollTop - container.clientHeight < 2;
      let currentId: string | null = null;
      const currentTurns = turnsRef.current;

      for (let index = currentTurns.length - 1; index >= 0; index -= 1) {
        const turn = currentTurns[index];
        if (!turn) continue;
        const element = messageElementsRef.current.get(turn.messageId);
        if (!element || !container.contains(element)) continue;

        currentId = turn.messageId;
        if (atBottom || element.getBoundingClientRect().top <= anchor) break;
      }
      setActiveId(currentId);
    };
    const scheduleMeasure = () => {
      if (frame === null) frame = window.requestAnimationFrame(measure);
    };

    scheduleMeasureRef.current = scheduleMeasure;
    scheduleMeasure();
    container.addEventListener("scroll", scheduleMeasure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleMeasure);
    observer?.observe(container);
    if (container.firstElementChild) observer?.observe(container.firstElementChild);
    return () => {
      scheduleMeasureRef.current = null;
      dragRef.current = null;
      container.removeEventListener("scroll", scheduleMeasure);
      observer?.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [messageElementsRef, scrollContainerRef, visible]);

  useLayoutEffect(() => {
    const rail = railRef.current;
    const tick = activeId ? ticksRef.current.get(activeId) : undefined;
    if (!rail || !tick || hoveredId || focusedId) return;
    const railBounds = rail.getBoundingClientRect();
    const tickBounds = tick.getBoundingClientRect();
    if (tickBounds.top < railBounds.top) rail.scrollTop += tickBounds.top - railBounds.top;
    if (tickBounds.bottom > railBounds.bottom) rail.scrollTop += tickBounds.bottom - railBounds.bottom;
  }, [activeId, hoveredId, focusedId, visible]);

  useEffect(() => {
    if (!visible || !onOpenSearch) return;
    const handleSearch = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "f") return;
      if (!(event.target instanceof Node)) return;
      if (navRef.current?.contains(event.target) || scrollContainerRef.current?.contains(event.target)) {
        event.preventDefault();
        onOpenSearch();
      }
    };
    document.addEventListener("keydown", handleSearch);
    return () => document.removeEventListener("keydown", handleSearch);
  }, [onOpenSearch, scrollContainerRef, visible]);

  if (!visible) return null;

  const jumpTo = (index: number) => {
    const turn = turns[index];
    if (turn) onJumpToMessage(turn.messageId);
  };

  const handleTickKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = turns.length - 1;
    const nextIndex = {
      ArrowUp: Math.max(0, index - 1), ArrowDown: Math.min(last, index + 1), Home: 0, End: last,
    }[event.key];
    const turn = nextIndex === undefined ? undefined : turns[nextIndex];
    if (!turn) return;
    event.preventDefault();
    event.stopPropagation();
    setHoveredId(null);
    setFocusedId(turn.messageId);
    ticksRef.current.get(turn.messageId)?.focus();
  };

  const startScrub = (event: PointerEvent<HTMLButtonElement>, messageId: string) => {
    if (event.button !== 0 || dragRef.current) return;
    dragRef.current = { pointerId: event.pointerId, messageId };
    railRef.current?.setPointerCapture?.(event.pointerId);
    setHoveredId(messageId);
    onJumpToMessage(messageId);
  };

  const scrub = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const y = Math.max(bounds.top + 1, Math.min(event.clientY, bounds.bottom - 1));
    const hit = document.elementFromPoint(bounds.left + bounds.width / 2, y)?.closest<HTMLElement>("[data-turn-id]");
    const messageId = hit?.dataset.turnId;
    if (messageId && messageId !== drag.messageId && event.currentTarget.contains(hit)) {
      drag.messageId = messageId;
      setHoveredId(messageId);
      onJumpToMessage(messageId);
    }
  };

  const finishScrub = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.pointerType !== "mouse") setHoveredId(null);
  };

  const date = preview ? new Date(preview.createdAt) : null;
  const timestamp = date && !Number.isNaN(date.getTime()) ? timestampFormat.format(date) : null;

  return (
    <div className="pointer-events-none absolute inset-y-0 right-2 z-10 flex items-center">
      <nav ref={navRef} aria-label="会话时间线" className="group/minimap pointer-events-auto relative flex max-h-[80%] flex-col items-center gap-0.5">
        {onOpenSearch && (
          <Button size="icon-xs" variant="ghost-muted" aria-label="搜索会话" aria-keyshortcuts="Control+F" title="搜索会话 (Ctrl+F)" onClick={onOpenSearch} className="opacity-0 transition-opacity group-hover/minimap:opacity-100 group-focus-within/minimap:opacity-100 pointer-coarse:opacity-100">
            <Search aria-hidden="true" className="size-3" />
          </Button>
        )}
        <Button size="icon-xs" variant="ghost-muted" aria-label="上一轮" title="上一轮" disabled={activeIndex === 0} onClick={() => jumpTo(activeIndex - 1)} className="opacity-0 transition-opacity group-hover/minimap:opacity-100 group-focus-within/minimap:opacity-100 pointer-coarse:opacity-100">
          <ChevronUp aria-hidden="true" className="size-3.5" />
        </Button>
        <div
          ref={railRef}
          onPointerMove={scrub}
          onPointerUp={finishScrub}
          onPointerCancel={finishScrub}
          onLostPointerCapture={finishScrub}
          onPointerLeave={() => setHoveredId(null)}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
          }}
          className="flex min-h-0 touch-none flex-col overflow-y-auto overscroll-contain rounded-md [scrollbar-width:none]"
        >
          {turns.map((turn, index) => {
            const active = index === activeIndex;
            const distance = previewIndex === -1 ? (active || turn.matchesSearch ? 0 : 2) : Math.abs(index - previewIndex);
            return (
              <button
                key={turn.messageId}
                ref={node => {
                  if (node) ticksRef.current.set(turn.messageId, node);
                  else ticksRef.current.delete(turn.messageId);
                }}
                data-turn-id={turn.messageId}
                type="button"
                aria-label={`第 ${index + 1} 轮${turn.matchesSearch ? "，匹配搜索" : ""}`}
                aria-current={active ? "true" : undefined}
                aria-describedby={index === previewIndex ? previewId : undefined}
                tabIndex={turn.messageId === tabStopId ? 0 : -1}
                onFocus={event => {
                  if (event.currentTarget.matches(":focus-visible")) {
                    setHoveredId(null);
                    setFocusedId(turn.messageId);
                  }
                }}
                onKeyDown={event => handleTickKeyDown(event, index)}
                onPointerEnter={event => {
                  if (event.pointerType !== "touch" && !dragRef.current) setHoveredId(turn.messageId);
                }}
                onPointerDown={event => startScrub(event, turn.messageId)}
                onClick={event => {
                  if (event.detail === 0) onJumpToMessage(turn.messageId);
                }}
                className="flex h-[11px] shrink-0 cursor-pointer items-center justify-end rounded px-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
              >
                <span aria-hidden="true" className={cn(
                  "h-[2.5px] w-6 origin-right rounded-full motion-safe:transition-[scale,background-color] motion-safe:duration-150",
                  tickScales[Math.min(distance, tickScales.length - 1)],
                  turn.matchesSearch ? "bg-[#51a2ff]" : active ? "bg-[var(--foreground)]/80" : "bg-[var(--muted-foreground)]/35",
                )} />
              </button>
            );
          })}
        </div>
        <Button size="icon-xs" variant="ghost-muted" aria-label="下一轮" title="下一轮" disabled={activeIndex >= turns.length - 1} onClick={() => jumpTo(activeIndex + 1)} className="opacity-0 transition-opacity group-hover/minimap:opacity-100 group-focus-within/minimap:opacity-100 pointer-coarse:opacity-100">
          <ChevronDown aria-hidden="true" className="size-3.5" />
        </Button>

        {preview && (
          <div id={previewId} role="tooltip" className="dropdown-glass pointer-events-none absolute right-full top-1/2 mr-2 w-60 max-w-[calc(100vw-3.5rem)] -translate-y-1/2 rounded-xl p-2.5 text-[var(--foreground)]">
            <div className="mb-1 flex items-center gap-2 text-[10px] text-[var(--muted-foreground)]">
              <span className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-raised)] px-1.5 py-0.5 font-mono-code font-medium">#{previewIndex + 1}</span>
              {timestamp && <time dateTime={preview.createdAt}>{timestamp}</time>}
            </div>
            <div className="truncate text-[12px] font-medium">{plainExcerpt(preview.prompt, 180)}</div>
            {preview.reply && <div className="mt-0.5 line-clamp-3 text-[11px] leading-relaxed text-[var(--muted-foreground)]">{plainExcerpt(preview.reply, 320)}</div>}
          </div>
        )}
      </nav>
    </div>
  );
}
