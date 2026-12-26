/*
 * T3 Code-style WorkLog & Live Working Status panel for The House of Agents.
 * Combines compact collapsible tool groups, reasoning traces, real-time elapsed timers,
 * sweeping shimmer indicators, and live subprocess output tails.
 */
import type { SessionActivity, ToolCallRecord } from "@hoa/contracts";
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileSearch,
  Globe,
  LoaderCircle,
  Minimize2,
  Network,
  ShieldAlert,
  Terminal,
  Wrench,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { CopyButton } from "./ui/primitives";
import {
  ActivityShimmerOverlay,
  ElapsedTimer,
  ShellCommandBlock,
  useElapsedSeconds,
  WorkLogBlock,
  WorkLogButton,
  WorkLogDetails,
  WorkLogList,
  WorkLogRow,
} from "./WorkLog";

interface ParsedToolMeta {
  category: "command" | "read" | "edit" | "mcp" | "web" | "other";
  server?: string;
  label: string;
  actionVerb: string;
  summary: string;
  rawCommand?: string;
}

function summarizeScalar(value: unknown, maxLen = 84): string {
  if (value === null || value === undefined) return "";
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  const oneLine = raw.replace(/\s+/g, " ").trim();
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen - 1)}…` : oneLine;
}

function extractRawCommand(name: string, input: unknown): string | undefined {
  const lower = name.toLowerCase();
  if (lower !== "bash" && lower !== "command" && lower !== "shell" && lower !== "run_command") return undefined;
  if (typeof input === "string") return input;
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    if (typeof obj.command === "string") return obj.command;
    if (typeof obj.cmd === "string") return obj.cmd;
  }
  return undefined;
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

  const priorityKeys =
    lower === "bash" || lower === "command" || lower === "shell"
      ? ["command", "cmd", "description"]
      : ["file_path", "path", "target_file", "pattern", "query", "url", "binary", "session_id", "command", "name", "action", "view"];

  for (const key of priorityKeys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return summarizeScalar(val);
  }
  const entries = Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (entries.length === 0) return "";
  const [firstKey, firstVal] = entries[0]!;
  return summarizeScalar(`${firstKey}=${typeof firstVal === "string" ? firstVal : JSON.stringify(firstVal)}`);
}

export function parseToolMeta(tool: ToolCallRecord): ParsedToolMeta {
  const rawName = tool.name || "tool";
  const summary = summarizeInput(rawName, tool.input);
  const rawCommand = extractRawCommand(rawName, tool.input);

  if (rawName.startsWith("mcp__")) {
    const rest = rawName.slice(5);
    const sep = rest.indexOf("__");
    if (sep > 0) {
      const server = rest.slice(0, sep);
      const label = rest.slice(sep + 2);
      return { category: "mcp", server, label, actionVerb: `调用 ${server}:${label}`, summary };
    }
    return { category: "mcp", label: rest, actionVerb: `调用 ${rest}`, summary };
  }

  const lower = rawName.toLowerCase();
  if (lower === "bash" || lower === "command" || lower === "shell" || lower === "run_command") {
    return {
      category: "command",
      label: rawName === "command" ? "Shell" : rawName,
      actionVerb: "运行命令",
      summary,
      rawCommand,
    };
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
    return { category: "read", label: rawName, actionVerb: `读取/检索 (${rawName})`, summary };
  }
  if (
    lower === "edit" ||
    lower === "write" ||
    lower === "multiedit" ||
    lower === "notebookedit" ||
    lower === "file_change"
  ) {
    return {
      category: "edit",
      label: rawName === "file_change" ? "Edit" : rawName,
      actionVerb: "编辑文件",
      summary,
    };
  }
  if (lower.includes("web") || lower.includes("fetch")) {
    return { category: "web", label: rawName, actionVerb: `请求网络 (${rawName})`, summary };
  }
  return { category: "other", label: rawName, actionVerb: `执行 ${rawName}`, summary };
}

export function CategoryIcon({ category, className }: { category: ParsedToolMeta["category"]; className?: string }) {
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
      return <Check className="h-3 w-3 shrink-0 text-emerald-500/75" />;
    case "error":
    case "denied":
      return <AlertCircle className="h-3 w-3 shrink-0 text-rose-400" />;
    case "pending":
      return <ShieldAlert className="h-3 w-3 shrink-0 text-amber-400" />;
    case "interrupted":
      return <AlertCircle className="h-3 w-3 shrink-0 text-amber-400/80" />;
  }
}

function lastOutputLines(output: string | undefined, maxLines = 4): string {
  if (!output) return "";
  const lines = output.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") lines.pop();
  return lines.slice(-maxLines).join("\n");
}

function lastThoughtPreview(thinking: string | undefined): string {
  if (!thinking) return "";
  const lines = thinking
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  return lines.slice(-2).join(" ");
}

export function CompactToolRow({
  tool,
  compact,
}: {
  tool: ToolCallRecord;
  compact?: boolean;
}) {
  const isRunning = tool.status === "running" || tool.status === "approved";
  const [expanded, setExpanded] = useState(tool.status === "error" || tool.status === "pending");
  const meta = useMemo(() => parseToolMeta(tool), [tool]);
  const hasPayload = tool.input !== undefined || tool.output !== undefined;

  return (
    <WorkLogRow
      toggle={
        hasPayload
          ? {
              role: "button",
              tabIndex: 0,
              "aria-expanded": expanded,
              onClick: () => setExpanded(v => !v),
              onKeyDown: e => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setExpanded(v => !v);
                }
              },
            }
          : undefined
      }
      icon={
        <CategoryIcon
          category={meta.category}
          className={cn(
            "h-3.5 w-3.5 shrink-0",
            meta.category === "mcp"
              ? "text-[#51a2ff]/85"
              : tool.status === "error" || tool.status === "denied"
                ? "text-rose-400"
                : "text-[var(--muted-foreground)]/80",
          )}
        />
      }
      label={
        <span className={cn("inline-flex max-w-full items-baseline gap-1.5", compact ? "text-[11px]" : "text-[12px]")}>
          {tool.parentToolCallId && (
            <span className="shrink-0 rounded bg-[var(--surface-raised)] px-1 font-mono-code text-[9.5px] text-[var(--muted-foreground)]">
              子任务
            </span>
          )}
          {meta.server && (
            <span className="shrink-0 rounded bg-[var(--surface-raised)] px-1 font-mono-code text-[10px] text-[var(--muted-foreground)]">
              {meta.server}
            </span>
          )}
          <span className={cn("shrink-0 font-mono-code font-medium", isRunning ? "live-tool-shine" : "text-[var(--foreground)]/85")}>
            {meta.label}
          </span>
          {meta.summary && (
            <span className="min-w-0 truncate font-mono-code text-[11px] text-[var(--muted-foreground)]/80">
              {meta.summary}
            </span>
          )}
        </span>
      }
      trailing={
        <span className="flex shrink-0 items-center gap-1.5 pl-2">
          {tool.startedAt && (
            <ElapsedTimer
              startedAt={tool.startedAt}
              completedAt={tool.completedAt}
              live={isRunning}
              className="text-[10.5px] text-[var(--muted-foreground)]/70"
            />
          )}
          <ToolRowStatus status={tool.status} />
          {hasPayload && (
            expanded ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]/60" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]/40 opacity-0 transition-opacity group-hover/timeline-row:opacity-100" />
            )
          )}
        </span>
      }
    >
      {expanded && hasPayload && (
        <WorkLogDetails kind="compact-panel" followLive={isRunning}>
          {meta.category === "command" ? (
            <ShellCommandBlock
              command={meta.rawCommand}
              output={tool.output}
              live={isRunning}
              waitingHint={isRunning ? "进程运行中，正在等待输出或退出…" : undefined}
              compact={compact}
            />
          ) : (
            <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)]/80 p-2 font-mono-code text-[11px]">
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
        </WorkLogDetails>
      )}
    </WorkLogRow>
  );
}

export function ReasoningTraceRow({ thinking, live }: { thinking: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  const preview = useMemo(() => lastThoughtPreview(thinking), [thinking]);
  if (!thinking.trim()) return null;

  return (
    <WorkLogRow
      toggle={{
        role: "button",
        tabIndex: 0,
        "aria-expanded": open,
        onClick: () => setOpen(v => !v),
        onKeyDown: e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen(v => !v);
          }
        },
      }}
      icon={<Brain className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]/80" />}
      label={
        <span className="inline-flex max-w-full items-baseline gap-1.5 text-[12px]">
          <span className={cn("shrink-0 font-medium", live ? "live-tool-shine" : "text-[var(--foreground)]/80")}>
            {live ? "正在思考" : "思考过程"}
          </span>
          {preview && !open && (
            <span className="min-w-0 truncate text-[11.5px] text-[var(--muted-foreground)]/75">
              {preview}
            </span>
          )}
        </span>
      }
      trailing={
        open ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]/60" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]/50" />
        )
      }
    >
      {open && (
        <WorkLogDetails kind="text" followLive={live}>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/70 px-3 py-2 text-[11.5px] leading-relaxed whitespace-pre-wrap text-[var(--muted-foreground)]">
            {thinking}
          </div>
        </WorkLogDetails>
      )}
    </WorkLogRow>
  );
}

/**
 * T3 Code-style bottom live status strip rendered when a turn is starting up
 * (e.g. starting local MCP, launching Agent CLI, verifying MCP allowlist)
 * before the streaming assistant message has appeared yet.
 */
export function LiveWorkingBar({
  activity,
  fallbackLabel = "正在连接 Agent…",
}: {
  activity: SessionActivity | null | undefined;
  fallbackLabel?: string;
}) {
  const label = activity?.label ?? fallbackLabel;
  const detail = activity?.detail;
  const phase = activity?.phase ?? "launching_agent";

  const icon =
    phase === "compacting" ? (
      <Minimize2 className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
    ) : phase === "starting_mcp" || phase === "verifying_mcp" ? (
      <Network className="h-3.5 w-3.5 shrink-0 text-[#51a2ff]" />
    ) : phase === "waiting_approval" ? (
      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
    ) : (
      <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-[#51a2ff]" />
    );

  return (
    <div className="border-b border-[var(--border)]/60 pb-2 pt-1 select-none">
      <div className="flex min-h-6 min-w-0 items-center gap-2 px-1 text-[12.5px] leading-relaxed text-[var(--muted-foreground)] tabular-nums">
        {icon}
        <span className="relative min-w-0 shrink overflow-hidden whitespace-nowrap">
          <span className="block truncate font-medium">{label}</span>
          <ActivityShimmerOverlay className="font-medium">{label}</ActivityShimmerOverlay>
        </span>
        {detail && (
          <span className="min-w-0 flex-1 truncate font-mono-code text-[11.5px] text-[var(--muted-foreground)]/75">
            {detail}
          </span>
        )}
        {activity?.startedAt && (
          <ElapsedTimer
            startedAt={activity.startedAt}
            live
            className="ml-auto shrink-0 text-[11.5px] text-[var(--muted-foreground)]"
          />
        )}
      </div>
    </div>
  );
}

/**
 * T3 Code-style compressed work log & live execution monitor.
 * - While streaming: renders T3 Code's WorkingTimelineRow ("正在执行 · 14s") +
 *   active sweeping-shimmer row (Thinking / Running $ cmd / Calling MCP) +
 *   live subprocess output tail / silent waiting hint so it never looks frozen.
 * - When completed: folds into a single slim WorkDisclosure line with elapsed time
 *   and expandable WorkLogList timeline.
 */
export function ToolWorkLog({
  toolCalls,
  thinking,
  activity,
  startedAt,
  completedAt,
  streaming = false,
  compact = false,
}: {
  toolCalls: readonly ToolCallRecord[];
  thinking?: string;
  activity?: SessionActivity | null;
  startedAt?: string;
  completedAt?: string;
  streaming?: boolean;
  compact?: boolean;
}) {
  const hasActiveTool = toolCalls.some(t => t.status === "running" || t.status === "approved");
  const hasError = toolCalls.some(t => t.status === "error" || t.status === "denied");
  const hasPending = toolCalls.some(t => t.status === "pending");
  const hasThinking = Boolean(thinking && thinking.trim().length > 0);
  const isLive = streaming || hasActiveTool;

  const userToggledRef = useRef(false);
  const [open, setOpen] = useState<boolean>(() => hasError || hasPending);

  useEffect(() => {
    if (userToggledRef.current) return;
    if (hasError || hasPending) setOpen(true);
    else if (!isLive) setOpen(false);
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

  const activeTool = useMemo(
    () => [...toolCalls].reverse().find(t => t.status === "running" || t.status === "approved"),
    [toolCalls],
  );
  const activeMeta = useMemo(() => (activeTool ? parseToolMeta(activeTool) : null), [activeTool]);
  const activeToolSeconds = useElapsedSeconds(activeTool?.startedAt, activeTool?.completedAt, Boolean(activeTool));

  if (toolCalls.length === 0 && !hasThinking && !isLive) return null;

  const completedCount = toolCalls.filter(t => t.status === "completed").length;
  const errorCount = toolCalls.filter(t => t.status === "error" || t.status === "denied").length;
  const interruptedCount = toolCalls.filter(t => t.status === "interrupted").length;
  const workStartIso = activity?.startedAt ?? startedAt ?? toolCalls[0]?.startedAt;

  // LIVE VIEW — T3 Code's WorkingTimelineRow + LiveWorkEntryRow + live output tail
  if (isLive) {
    const isCompacting = activity?.phase === "compacting";
    const isWaitingApproval = hasPending || activity?.phase === "waiting_approval";
    const livePhaseTitle = isCompacting
      ? "正在压缩上下文"
      : isWaitingApproval
        ? "等待人工确认"
        : activeTool && activeMeta
          ? activeMeta.category === "command"
            ? "等待命令执行完成"
            : activeMeta.category === "mcp"
              ? "等待 MCP 工具返回"
              : "正在执行工具"
          : activity?.label?.replace(/[….]$/, "") || "正在思考";

    const liveSubLabel = activeTool && activeMeta
      ? activeMeta.summary
        ? `${activeMeta.actionVerb} · ${activeMeta.summary}`
        : activeMeta.actionVerb
      : activity?.detail || (hasThinking ? lastThoughtPreview(thinking) : "等待模型流式返回…");

    const liveOutputTail = activeTool ? lastOutputLines(activeTool.output, compact ? 3 : 5) : "";
    const showSilentProcessWait =
      Boolean(activeTool) &&
      !liveOutputTail &&
      (activeToolSeconds ?? 0) >= 2;

    const silentWaitReason =
      activeMeta?.category === "command"
        ? `子进程正在执行，等待输出或退出… (${activeToolSeconds}s)`
        : activeMeta?.category === "mcp"
          ? `已发出 MCP 请求，等待 ${activeMeta.server ?? "服务端"} 响应… (${activeToolSeconds}s)`
          : `工具正在运行中，等待返回… (${activeToolSeconds}s)`;

    return (
      <WorkLogBlock layout="standalone">
        {/* T3 Code WorkingTimelineRow header with live ticking clock */}
        <div className="border-b border-[var(--border)]/60 pb-1.5 pt-0.5 select-none">
          <div className="flex min-h-6 min-w-0 items-center justify-between gap-2 px-1 text-[12px] leading-relaxed text-[var(--muted-foreground)] tabular-nums">
            <button
              type="button"
              onClick={() => {
                userToggledRef.current = true;
                setOpen(v => !v);
              }}
              className="flex min-w-0 items-center gap-1.5 rounded-md text-left transition-colors hover:text-[var(--foreground)] cursor-pointer"
            >
              {isCompacting ? (
                <Minimize2 className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
              ) : isWaitingApproval ? (
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              ) : (
                <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-[#51a2ff]" />
              )}
              <span className="relative min-w-0 shrink overflow-hidden whitespace-nowrap font-medium">
                <span>
                  {livePhaseTitle}
                  {workStartIso ? (
                    <>
                      {" · "}
                      <ElapsedTimer startedAt={workStartIso} live />
                    </>
                  ) : null}
                </span>
                <ActivityShimmerOverlay>
                  <span>
                    {livePhaseTitle}
                    {workStartIso ? (
                      <>
                        {" · "}
                        <ElapsedTimer startedAt={workStartIso} live />
                      </>
                    ) : null}
                  </span>
                </ActivityShimmerOverlay>
              </span>
              {toolCalls.length > 0 && (
                <span className="shrink-0 font-mono-code text-[11px] text-[var(--muted-foreground)]/75">
                  ({completedCount}/{toolCalls.length})
                </span>
              )}
              {(toolCalls.length > 0 || hasThinking) && (
                open ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" />
                )
              )}
            </button>
          </div>

          {/* T3 Code LiveWorkEntryRow: exact active tool / thought line with sweeping shine */}
          <div className="mt-0.5 px-1">
            <WorkLogRow
              icon={
                activeTool && activeMeta ? (
                  <CategoryIcon
                    category={activeMeta.category}
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      activeMeta.category === "mcp" ? "text-[#51a2ff]" : "text-[var(--muted-foreground)]",
                    )}
                  />
                ) : (
                  <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                )
              }
              label={<span className="live-tool-shine block truncate font-mono-code text-[12px]">{liveSubLabel}</span>}
              trailing={
                activeTool?.startedAt ? (
                  <ElapsedTimer
                    startedAt={activeTool.startedAt}
                    live
                    className="shrink-0 pl-2 text-[11px] text-[var(--muted-foreground)]/80"
                  />
                ) : null
              }
            />
          </div>

          {/* Live subprocess output tail or explicit "waiting for process" indicator */}
          {activeTool && (liveOutputTail || showSilentProcessWait) && !open && (
            <div className="mt-1.5 px-1">
              <ShellCommandBlock
                command={activeMeta?.category === "command" ? activeMeta.rawCommand : undefined}
                output={liveOutputTail}
                live
                waitingHint={showSilentProcessWait ? silentWaitReason : undefined}
                compact
              />
            </div>
          )}
        </div>

        {/* Optional expanded full work log while still streaming */}
        {open && (toolCalls.length > 0 || hasThinking) && (
          <div className="mt-1">
            <WorkLogList>
              {hasThinking && thinking && <ReasoningTraceRow thinking={thinking} live={!activeTool} />}
              {toolCalls.map(tc => (
                <CompactToolRow key={tc.id} tool={tc} compact={compact} />
              ))}
            </WorkLogList>
          </div>
        )}
      </WorkLogBlock>
    );
  }

  // COMPLETED / IDLE VIEW — T3 Code sleek single-line WorkGroupHeader disclosure
  const headerTitle =
    errorCount > 0
      ? `执行了 ${toolCalls.length} 项操作 · ${errorCount} 项异常`
      : hasPending
        ? `执行了 ${toolCalls.length} 项操作 · 等待确认`
        : interruptedCount > 0
          ? `执行了 ${toolCalls.length} 项操作 · ${interruptedCount} 项已中断`
          : toolCalls.length > 0
            ? `已完成 ${toolCalls.length} 项操作`
            : "已思考";

  const inlineDigest =
    summaryParts.length > 0
      ? summaryParts.slice(0, 4).join(" · ") + (summaryParts.length > 4 ? ` · +${summaryParts.length - 4}` : "")
      : hasThinking
        ? lastThoughtPreview(thinking)
        : "";

  return (
    <WorkLogBlock layout="standalone">
      <WorkLogButton
        aria-expanded={open}
        onClick={() => {
          userToggledRef.current = true;
          setOpen(v => !v);
        }}
        icon={
          errorCount > 0 ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          ) : hasPending ? (
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          ) : interruptedCount > 0 ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400/85" />
          ) : toolCalls.length === 0 && hasThinking ? (
            <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]/80" />
          ) : (
            <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500/75" />
          )
        }
        label={
          <span className={cn("inline-flex max-w-full items-baseline gap-1.5", compact ? "text-[11px]" : "text-[12px]")}>
            <span
              className={cn(
                "shrink-0 font-medium",
                errorCount > 0
                  ? "text-rose-400"
                  : hasPending || interruptedCount > 0
                    ? "text-amber-400"
                    : "text-[var(--muted-foreground)] group-hover/timeline-row:text-[var(--foreground)]",
              )}
            >
              {headerTitle}
            </span>
            {inlineDigest && !open && (
              <span className="min-w-0 truncate font-mono-code text-[11px] text-[var(--muted-foreground)]/65">
                — {inlineDigest}
              </span>
            )}
          </span>
        }
        trailing={
          <span className="flex shrink-0 items-center gap-1.5 pl-2 text-[var(--muted-foreground)]/70">
            {startedAt && completedAt && (
              <ElapsedTimer startedAt={startedAt} completedAt={completedAt} className="text-[10.5px]" />
            )}
            {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
          </span>
        }
      />

      {open && (
        <div className="mt-0.5">
          <WorkLogList>
            {hasThinking && thinking && <ReasoningTraceRow thinking={thinking} live={false} />}
            {toolCalls.map(tc => (
              <CompactToolRow key={tc.id} tool={tc} compact={compact} />
            ))}
          </WorkLogList>
        </div>
      )}
    </WorkLogBlock>
  );
}
