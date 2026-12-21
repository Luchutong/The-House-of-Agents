/*
 * WorkLog, ActivityShimmerOverlay, ElapsedTimer, and ShellCommandBlock primitives
 * ported from T3 Code (https://github.com/pingdotgg/t3code, MIT License, Copyright (c) 2026 T3 Tools Inc.)
 * and adapted for The House of Agents.
 */
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { cn } from "../lib/cn";
import { CopyButton } from "./ui/primitives";

const GroupedRows = createContext(false);

export function WorkLogBlock({
  layout = "standalone",
  continues = false,
  children,
}: {
  layout?: "standalone" | "group-header" | "group-content";
  continues?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={
        continues || layout === "group-header"
          ? "pb-0"
          : layout === "group-content"
            ? "pb-1"
            : "pb-1.5"
      }
    >
      {children}
    </div>
  );
}

export function WorkLogList({ children }: { children: ReactNode }) {
  return (
    <GroupedRows.Provider value={true}>
      <div className="ml-2.5 flex min-w-0 flex-col border-l border-[var(--border)] pl-2.5">{children}</div>
    </GroupedRows.Provider>
  );
}

type RowContent = {
  icon?: ReactNode;
  label: ReactNode;
  trailing?: ReactNode;
  wrapLabel?: boolean;
};

const focusRingClassName =
  "rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]/70";

type LineProps = Omit<ComponentProps<"div">, "className" | "style" | "children">;

function WorkLogLine({ icon, label, trailing, wrapLabel, ...lineProps }: RowContent & LineProps) {
  return (
    <div
      {...lineProps}
      className={cn(
        "flex min-h-6 min-w-0 gap-1.5 text-[12.5px] leading-relaxed select-none [&_*]:select-none",
        wrapLabel ? "items-start" : "items-center",
        lineProps.role === "button" && focusRingClassName,
      )}
    >
      <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
        {icon ? (
          <span className="relative min-w-5 shrink-0 leading-0">
            <span className="inline-block h-5 min-w-5 overflow-hidden align-[calc(0.5cap_-_0.65rem)]">
              <span className="flex size-full items-center justify-center">{icon}</span>
            </span>
          </span>
        ) : null}
        <div
          className={cn(
            "min-w-0 flex-1 text-[var(--muted-foreground)]",
            wrapLabel ? "break-words" : "truncate [&_*]:whitespace-nowrap",
          )}
        >
          {label}
        </div>
      </div>
      {trailing}
    </div>
  );
}

function useRowClassName(interactive: boolean, focusable = interactive) {
  const grouped = useContext(GroupedRows);
  return cn(
    "group/timeline-row relative w-full min-w-0 rounded-md px-1 text-left transition-colors",
    grouped ? "py-0" : "py-0.5",
    interactive && "cursor-pointer hover:bg-[var(--sidebar-row-hover)]/70",
    focusable && focusRingClassName,
  );
}

export function WorkLogButton({
  icon,
  label,
  trailing,
  wrapLabel = false,
  ...buttonProps
}: RowContent & Omit<ComponentProps<"button">, "className" | "style" | "children">) {
  const className = useRowClassName(true);
  return (
    <button {...buttonProps} type="button" className={className}>
      <WorkLogLine icon={icon} label={label} trailing={trailing} wrapLabel={wrapLabel} />
    </button>
  );
}

type RowProps = Omit<ComponentProps<"div">, "className" | "style"> & {
  toggle?: LineProps;
};

export function WorkLogRow({
  icon,
  label,
  trailing,
  wrapLabel = false,
  toggle,
  children,
  ...rowProps
}: RowContent & RowProps) {
  const className = useRowClassName(rowProps.onClick !== undefined || toggle !== undefined, false);
  const detailsId = useId();
  return (
    <div {...rowProps} className={className}>
      <WorkLogLine
        aria-controls={toggle ? detailsId : undefined}
        {...toggle}
        icon={icon}
        label={label}
        trailing={trailing}
        wrapLabel={wrapLabel}
      />
      {toggle ? <div id={detailsId}>{children}</div> : children}
    </div>
  );
}

const LIVE_EDGE_PX = 6;

export function WorkLogDetails({
  children,
  kind = "text",
  followLive = false,
}: {
  children: ReactNode;
  kind?: "text" | "panel" | "compact-panel";
  followLive?: boolean;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef(true);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (followLive && atLiveEdgeRef.current && scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  });

  return (
    <div
      ref={scrollerRef}
      onScroll={event => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        atLiveEdgeRef.current = scrollHeight - scrollTop - clientHeight <= LIVE_EDGE_PX;
      }}
      className={cn(
        "cursor-auto select-text",
        kind === "text"
          ? "ml-6 flex max-h-72 flex-col gap-2 overflow-auto px-0.5 py-1"
          : kind === "panel"
            ? "ml-1 mt-1 mb-1.5"
            : "ml-1 my-1",
      )}
      onClick={event => event.stopPropagation()}
      onPointerDown={event => event.stopPropagation()}
    >
      {children}
    </div>
  );
}

export function ActivityShimmerOverlay({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span aria-hidden className="live-activity-focus pointer-events-none absolute inset-y-0 select-none">
      <span className="live-activity-focus-counter block">
        <span className={cn("live-activity-focus-aligned block text-[var(--foreground)]", className)}>
          {children}
        </span>
      </span>
    </span>
  );
}

export function formatElapsedMs(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 1000) return `${Math.max(0, Math.round(safe / 100) / 10)}s`;
  const totalSeconds = Math.floor(safe / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m ${String(totalSeconds % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function useElapsedSeconds(startedAt?: string, completedAt?: string, live = false): number | null {
  const startMs = startedAt ? Date.parse(startedAt) : NaN;
  const endMs = completedAt ? Date.parse(completedAt) : NaN;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!live || !Number.isFinite(startMs)) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [live, startMs]);

  if (!Number.isFinite(startMs)) return null;
  const targetMs = !live && Number.isFinite(endMs) ? endMs : nowMs;
  return Math.max(0, Math.floor((targetMs - startMs) / 1000));
}

export function ElapsedTimer({
  startedAt,
  completedAt,
  live = false,
  className,
}: {
  startedAt?: string;
  completedAt?: string;
  live?: boolean;
  className?: string;
}) {
  const startMs = startedAt ? Date.parse(startedAt) : NaN;
  const endMs = completedAt ? Date.parse(completedAt) : NaN;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!live || !Number.isFinite(startMs)) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [live, startMs]);

  if (!Number.isFinite(startMs)) return null;
  if (!live && !Number.isFinite(endMs)) return null;
  const elapsedMs = (live ? nowMs : endMs) - startMs;
  if (elapsedMs < 0) return null;

  return <span className={cn("font-mono-code tabular-nums", className)}>{formatElapsedMs(elapsedMs)}</span>;
}

export function ShellCommandBlock({
  command,
  output,
  live = false,
  elapsed,
  waitingHint,
  compact = false,
}: {
  command?: string;
  output?: string;
  live?: boolean;
  elapsed?: ReactNode;
  waitingHint?: string;
  compact?: boolean;
}) {
  const [cmdExpanded, setCmdExpanded] = useState(false);
  const outRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);

  useLayoutEffect(() => {
    const el = outRef.current;
    if (live && followRef.current && el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [live, output]);

  const trimmedCmd = command?.trim() ?? "";
  const isLongCmd = trimmedCmd.length > 180 || trimmedCmd.includes("\n");
  const trimmedOutput = output ?? "";

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--code-bg)] text-[11.5px] select-text">
      {(trimmedCmd || elapsed) && (
        <div className="flex items-start gap-2 bg-[var(--foreground)]/[0.04] px-2.5 py-1.5">
          {trimmedCmd ? (
            <>
              <span aria-hidden className="font-mono-code text-[var(--muted-foreground)] select-none">
                $
              </span>
              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    "font-mono-code whitespace-pre-wrap break-all text-[var(--foreground)]/90",
                    !cmdExpanded && isLongCmd && "line-clamp-3",
                  )}
                >
                  {trimmedCmd}
                </div>
                {isLongCmd && (
                  <button
                    type="button"
                    onClick={() => setCmdExpanded(v => !v)}
                    className="mt-0.5 text-[10.5px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                  >
                    {cmdExpanded ? "收起命令" : "展开完整命令"}
                  </button>
                )}
              </div>
            </>
          ) : (
            <span className="flex-1" />
          )}
          <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-[var(--muted-foreground)]">
            {elapsed}
            {trimmedCmd && <CopyButton text={trimmedCmd} />}
          </div>
        </div>
      )}

      {(trimmedOutput.length > 0 || waitingHint) && (
        <div className="border-t border-[var(--border)] px-2.5 py-1.5">
          {trimmedOutput.length > 0 ? (
            <pre
              ref={outRef}
              onScroll={e => {
                const el = e.currentTarget;
                followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
              }}
              className={cn(
                "overflow-auto font-mono-code whitespace-pre-wrap break-all text-[11px] leading-relaxed text-[var(--muted-foreground)]",
                compact ? "max-h-24" : "max-h-56",
              )}
            >
              {trimmedOutput}
            </pre>
          ) : (
            <div className="font-mono-code text-[11px] italic text-[var(--muted-foreground)]/80">
              {waitingHint}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
