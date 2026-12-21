import type { ToolCallRecord } from "@hoa/contracts";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileSearch,
  Globe,
  LoaderCircle,
  Network,
  ShieldAlert,
  Terminal,
  Wrench,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { CopyButton } from "./ui/primitives";

interface ParsedToolMeta {
  category: "command" | "read" | "edit" | "mcp" | "web" | "other";
  server?: string;
  label: string;
  summary: string;
}

function summarizeScalar(value: unknown, maxLen = 72): string {
  if (value === null || value === undefined) return "";
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  const oneLine = raw.replace(/\s+/g, " ").trim();
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen - 1)}…` : oneLine;
}

function summarizeInput(name: string, input: unknown): string {
  if (input === undefined || input === null) return "";
  if (typeof input === "string") return summarizeScalar(input);
  if (Array.isArray(input)) {
    if (input.length === 0) return "";
    const first = input[0];
    if (first && typeof first === "object" && "path" in first) {
      const p = String((first as Record<string, unknown>).path ?? "");
      return input.length > 1 ? `${p} (+${input.length - 1})` : p;
    }
    return `${input.length} 项`;
  }
  if (typeof input !== "object") return summarizeScalar(input);
  const obj = input as Record<string, unknown>;
  const lower = name.toLowerCase();

  // Prioritize common semantic keys just like T3 Code's WorkLog summarizer
  const priorityKeys =
    lower === "bash" || lower === "command"
      ? ["command", "cmd", "description"]
      : ["file_path", "path", "target_file", "pattern", "query", "url", "binary", "session_id", "command", "name", "action", "view"];

  for (const key of priorityKeys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) {
      return summarizeScalar(val);
    }
  }
  const entries = Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (entries.length === 0) return "";
  const [firstKey, firstVal] = entries[0]!;
  return summarizeScalar(`${firstKey}=${typeof firstVal === "string" ? firstVal : JSON.stringify(firstVal)}`);
}

function parseToolMeta(tool: ToolCallRecord): ParsedToolMeta {
  const rawName = tool.name || "tool";
  const summary = summarizeInput(rawName, tool.input);

  // Format mcp__server__tool cleanly
  if (rawName.startsWith("mcp__")) {
    const rest = rawName.slice(5);
    const sep = rest.indexOf("__");
    if (sep > 0) {
      return {
        category: "mcp",
        server: rest.slice(0, sep),
        label: rest.slice(sep + 2),
        summary,
      };
    }
    return { category: "mcp", label: rest, summary };
  }

  const lower = rawName.toLowerCase();
  if (lower === "bash" || lower === "command" || lower === "shell" || lower === "run_command") {
    return { category: "command", label: rawName === "command" ? "Shell" : rawName, summary };
  }
  if (
    lower === "read" ||
    lower === "glob" ||
    lower === "grep" ||
    lower === "ls" ||
    lower === "listmcpresourcestool" ||
    lower.includes("read") ||
    lower.includes("search") ||
    lower.includes("find")
  ) {
    return { category: "read", label: rawName, summary };
  }
  if (
    lower === "edit" ||
    lower === "write" ||
    lower === "multiedit" ||
    lower === "notebookedit" ||
    lower === "file_change"
  ) {
    return { category: "edit", label: rawName === "file_change" ? "Edit" : rawName, summary };
  }
  if (lower.includes("web") || lower.includes("fetch")) {
    return { category: "web", label: rawName, summary };
  }
  return { category: "other", label: rawName, summary };
}

function CategoryIcon({ category, className }: { category: ParsedToolMeta["category"]; className?: string }) {
  switch (category) {
    case "command":
      return <Terminal className={className} />;
    case "read":
      return <FileSearch className={className} />;
    case "edit":
      return <FileCode2 className={className} />;
    case "mcp":
      return <Network className={className} />;
    case "web":
      return <Globe className={className} />;
    default:
      return <Wrench className={className} />;
  }
}

function ToolRowStatus({ status }: { status: ToolCallRecord["status"] }) {
  switch (status) {
    case "running":
    case "approved":
      return <LoaderCircle className="h-3 w-3 shrink-0 animate-spin text-[#51a2ff]" />;
    case "completed":
      return <Check className="h-3 w-3 shrink-0 text-emerald-500/70" />;
    case "error":
    case "denied":
      return <AlertCircle className="h-3 w-3 shrink-0 text-rose-400" />;
    case "pending":
      return <ShieldAlert className="h-3 w-3 shrink-0 text-amber-400" />;
    case "interrupted":
      return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400/70" />;
  }
}

function CompactToolRow({
  tool,
  compact,
}: {
  tool: ToolCallRecord;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(tool.status === "error" || tool.status === "pending");
  const meta = useMemo(() => parseToolMeta(tool), [tool]);
  const hasPayload = tool.input !== undefined || tool.output !== undefined;

  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => hasPayload && setExpanded(v => !v)}
        className={cn(
          "group/row flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors",
          hasPayload ? "hover:bg-[var(--sidebar-row-hover)]/80 cursor-pointer" : "cursor-default",
          compact ? "text-[11px]" : "text-[11.5px]",
        )}
      >
        <CategoryIcon
          category={meta.category}
          className={cn(
            "h-3 w-3 shrink-0",
            meta.category === "mcp"
              ? "text-[#51a2ff]/80"
              : tool.status === "error" || tool.status === "denied"
                ? "text-rose-400"
                : "text-[var(--muted-foreground)]/80",
          )}
        />
        {meta.server && (
          <span className="shrink-0 rounded bg-[var(--surface-raised)] px-1 py-0.2 font-mono-code text-[10px] text-[var(--muted-foreground)]">
            {meta.server}
          </span>
        )}
        <span className="shrink-0 font-mono-code font-medium text-[var(--foreground)]/85">
          {meta.label}
        </span>
        {meta.summary && (
          <span className="min-w-0 flex-1 truncate font-mono-code text-[11px] text-[var(--muted-foreground)]/80">
            {meta.summary}
          </span>
        )}
        {!meta.summary && <span className="flex-1" />}
        <ToolRowStatus status={tool.status} />
        {hasPayload && (
          expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]/60" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]/40 opacity-0 transition-opacity group-hover/row:opacity-100" />
          )
        )}
      </button>

      {expanded && hasPayload && (
        <div className="mb-1.5 ml-4 mt-1 space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)]/75 p-2 font-mono-code text-[11px]">
          {tool.input !== undefined && (
            <div>
              <div className="mb-0.5 flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--muted-foreground)]">
                <span>输入</span>
                <CopyButton
                  text={typeof tool.input === "string" ? tool.input : JSON.stringify(tool.input, null, 2)}
                />
              </div>
              <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[var(--code-bg)] px-2 py-1.5 text-[var(--foreground)]/85">
                {typeof tool.input === "string" ? tool.input : JSON.stringify(tool.input, null, 2)}
              </pre>
            </div>
          )}
          {tool.output !== undefined && (
            <div>
              <div className="mb-0.5 flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--muted-foreground)]">
                <span>输出</span>
                <CopyButton text={tool.output} />
              </div>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[var(--code-bg)] px-2 py-1.5 text-[var(--foreground)]/85">
                {tool.output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * T3 Code-style compressed work log for agent tool calls.
 * Groups all tool calls in a turn into a single sleek collapsible line when completed,
 * and shows live compact progress while streaming.
 */
export function ToolWorkLog({
  toolCalls,
  streaming = false,
  compact = false,
}: {
  toolCalls: readonly ToolCallRecord[];
  streaming?: boolean;
  compact?: boolean;
}) {
  const hasActive = toolCalls.some(t => t.status === "running" || t.status === "approved");
  const hasError = toolCalls.some(t => t.status === "error" || t.status === "denied");
  const hasPending = toolCalls.some(t => t.status === "pending");
  const isLive = streaming || hasActive;

  // Respect manual user toggle; otherwise auto-expand while live/errored/pending and fold once completed
  const userToggledRef = useRef(false);
  const [open, setOpen] = useState<boolean>(() => isLive || hasError || hasPending);

  useEffect(() => {
    if (userToggledRef.current) return;
    if (hasError || hasPending) setOpen(true);
    else if (!isLive) setOpen(false);
    else setOpen(true);
  }, [isLive, hasError, hasPending]);

  const summaryParts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const tc of toolCalls) {
      const meta = parseToolMeta(tc);
      const key = meta.server ? `${meta.server}:${meta.label}` : meta.label;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k));
  }, [toolCalls]);

  if (toolCalls.length === 0) return null;

  const activeTool = [...toolCalls].reverse().find(t => t.status === "running" || t.status === "approved");
  const activeMeta = activeTool ? parseToolMeta(activeTool) : null;
  const completedCount = toolCalls.filter(t => t.status === "completed").length;
  const errorCount = toolCalls.filter(t => t.status === "error" || t.status === "denied").length;
  const interruptedCount = toolCalls.filter(t => t.status === "interrupted").length;

  const headerTitle = isLive
    ? activeMeta
      ? `正在执行 · ${activeMeta.server ? `${activeMeta.server}:${activeMeta.label}` : activeMeta.label}`
      : `执行中 (${completedCount}/${toolCalls.length})`
    : errorCount > 0
      ? `执行了 ${toolCalls.length} 项操作 · ${errorCount} 项异常`
      : hasPending
        ? `执行了 ${toolCalls.length} 项操作 · 等待确认`
        : interruptedCount > 0
          ? `执行了 ${toolCalls.length} 项操作 · ${interruptedCount} 项已中断`
          : `已完成 ${toolCalls.length} 项操作`;

  const inlineDigest = isLive
    ? activeMeta?.summary || ""
    : summaryParts.slice(0, 4).join(" · ") + (summaryParts.length > 4 ? ` · +${summaryParts.length - 4}` : "");

  return (
    <div className="my-0.5 min-w-0">
      <button
        type="button"
        onClick={() => {
          userToggledRef.current = true;
          setOpen(v => !v);
        }}
        className={cn(
          "group/wl inline-flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left transition-colors hover:bg-[var(--sidebar-row-hover)] cursor-pointer",
          compact ? "text-[11px]" : "text-[11.5px]",
        )}
      >
        {open ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]" />
        )}
        {isLive ? (
          <LoaderCircle className="h-3 w-3 shrink-0 animate-spin text-[#51a2ff]" />
        ) : errorCount > 0 ? (
          <AlertCircle className="h-3 w-3 shrink-0 text-rose-400" />
        ) : hasPending ? (
          <ShieldAlert className="h-3 w-3 shrink-0 text-amber-400" />
        ) : interruptedCount > 0 ? (
          <AlertCircle className="h-3 w-3 shrink-0 text-amber-400/85" />
        ) : (
          <Check className="h-3 w-3 shrink-0 text-emerald-500/75" />
        )}
        <span
          className={cn(
            "shrink-0 font-medium",
            errorCount > 0
              ? "text-rose-400"
              : hasPending || interruptedCount > 0
                ? "text-amber-400"
                : "text-[var(--muted-foreground)] group-hover/wl:text-[var(--foreground)]",
          )}
        >
          {headerTitle}
        </span>
        {inlineDigest && !open && (
          <span className="min-w-0 truncate font-mono-code text-[11px] text-[var(--muted-foreground)]/65">
            — {inlineDigest}
          </span>
        )}
        {isLive && (
          <span className="shrink-0 font-mono-code text-[10.5px] text-[var(--muted-foreground)]/70">
            ({completedCount}/{toolCalls.length})
          </span>
        )}
      </button>

      {open && (
        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-[var(--border)] pl-2.5">
          {toolCalls.map(tc => (
            <CompactToolRow key={tc.id} tool={tc} compact={compact} />
          ))}
        </div>
      )}
    </div>
  );
}
