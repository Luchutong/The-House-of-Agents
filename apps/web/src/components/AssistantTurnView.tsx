/*
 * T3 Code-aligned staged assistant turn renderer.
 * - Streaming: renders Working header + chronologically interleaved narration segments
 *   and compact collapsible work groups (thinking + tool calls) + live output tail.
 * - Settled: applies T3 Code TurnFold (`deriveAssistantTurnStages`), folding all interim
 *   narration stages, thinking traces, and tool calls behind a single sleek WorkDisclosure
 *   toggle row while presenting the final answer cleanly below. Expanding reveals the
 *   complete staged chronological timeline (never a merged wall of text).
 */
import type { SessionActivity, SessionMessage } from "@hoa/contracts";
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  Minimize2,
  ShieldAlert,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn";
import {
  deriveAssistantTurnStages,
  type AssistantStage,
  type WorkStageItem,
} from "../lib/turnTimeline";
import { RichMarkdown } from "./RichMarkdown";
import {
  CategoryIcon,
  CompactToolRow,
  parseToolMeta,
  ReasoningTraceRow,
} from "./ToolWorkLog";
import {
  ActivityShimmerOverlay,
  ElapsedTimer,
  ShellCommandBlock,
  useElapsedSeconds,
  WorkLogBlock,
  WorkLogButton,
  WorkLogList,
  WorkLogRow,
} from "./WorkLog";

function summarizeWorkItems(items: readonly WorkStageItem[]): string {
  const counts = new Map<string, number>();
  let thinkingCount = 0;
  for (const item of items) {
    if (item.kind === "thinking") {
      thinkingCount += 1;
      continue;
    }
    const meta = parseToolMeta(item.tool);
    const key = meta.server ? `${meta.server}:${meta.label}` : meta.label;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k));
  if (parts.length > 0) {
    return parts.slice(0, 4).join(" · ") + (parts.length > 4 ? ` · +${parts.length - 4}` : "");
  }
  return thinkingCount > 0 ? "思考过程" : "";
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

function StageWorkGroup({
  stage,
  compact = false,
  defaultExpanded = false,
  inlineItems = false,
}: {
  stage: Extract<AssistantStage, { kind: "work-group" }>;
  compact?: boolean;
  defaultExpanded?: boolean;
  /** When true (inside an already-expanded TurnFold), render items directly without double nesting */
  inlineItems?: boolean;
}) {
  const toolItems = useMemo(
    () => stage.items.filter((it): it is Extract<WorkStageItem, { kind: "tool" }> => it.kind === "tool"),
    [stage.items],
  );
  const hasActive = toolItems.some(it => it.tool.status === "running" || it.tool.status === "approved");
  const errorCount = toolItems.filter(it => it.tool.status === "error" || it.tool.status === "denied").length;
  const pendingCount = toolItems.filter(it => it.tool.status === "pending").length;
  const interruptedCount = toolItems.filter(it => it.tool.status === "interrupted").length;

  const userToggledRef = useRef(false);
  const [open, setOpen] = useState<boolean>(() => defaultExpanded || errorCount > 0 || pendingCount > 0);

  useEffect(() => {
    if (userToggledRef.current) return;
    if (errorCount > 0 || pendingCount > 0) setOpen(true);
  }, [errorCount, pendingCount]);

  if (inlineItems) {
    return (
      <div className="flex flex-col">
        {stage.items.map(item =>
          item.kind === "thinking" ? (
            <ReasoningTraceRow key={item.id} thinking={item.text} live={false} />
          ) : (
            <CompactToolRow key={item.id} tool={item.tool} compact={compact} />
          ),
        )}
      </div>
    );
  }

  // Single item group: render directly as a sleek WorkLogRow (T3 Code single-entry rule)
  if (stage.items.length === 1) {
    const only = stage.items[0]!;
    return (
      <WorkLogBlock layout="standalone">
        {only.kind === "thinking" ? (
          <ReasoningTraceRow thinking={only.text} live={false} />
        ) : (
          <CompactToolRow tool={only.tool} compact={compact} />
        )}
      </WorkLogBlock>
    );
  }

  const digest = summarizeWorkItems(stage.items);
  const title = hasActive
    ? `正在执行 ${toolItems.length} 项操作`
    : errorCount > 0
      ? `执行了 ${toolItems.length} 项操作 · ${errorCount} 项异常`
      : pendingCount > 0
        ? `执行了 ${toolItems.length} 项操作 · 等待确认`
        : interruptedCount > 0
          ? `执行了 ${toolItems.length} 项操作 · ${interruptedCount} 项已中断`
          : toolItems.length > 0
            ? `已完成 ${toolItems.length} 项操作`
            : "已思考";

  return (
    <WorkLogBlock layout="standalone">
      <WorkLogButton
        aria-expanded={open}
        onClick={() => {
          userToggledRef.current = true;
          setOpen(v => !v);
        }}
        icon={
          hasActive ? (
            <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-[#51a2ff]" />
          ) : errorCount > 0 ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          ) : pendingCount > 0 ? (
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          ) : interruptedCount > 0 ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400/85" />
          ) : toolItems.length === 0 ? (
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
                  : pendingCount > 0 || interruptedCount > 0
                    ? "text-amber-400"
                    : "text-[var(--muted-foreground)] group-hover/timeline-row:text-[var(--foreground)]",
              )}
            >
              {title}
            </span>
            {digest && !open && (
              <span className="min-w-0 truncate font-mono-code text-[11px] text-[var(--muted-foreground)]/65">
                — {digest}
              </span>
            )}
          </span>
        }
        trailing={
          <span className="flex shrink-0 items-center gap-1.5 pl-2 text-[var(--muted-foreground)]/70">
            {stage.createdAt && stage.completedAt && !hasActive && (
              <ElapsedTimer startedAt={stage.createdAt} completedAt={stage.completedAt} className="text-[10.5px]" />
            )}
            {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
          </span>
        }
      />

      {open && (
        <div className="mt-0.5">
          <WorkLogList>
            {stage.items.map(item =>
              item.kind === "thinking" ? (
                <ReasoningTraceRow key={item.id} thinking={item.text} live={false} />
              ) : (
                <CompactToolRow key={item.id} tool={item.tool} compact={compact} />
              ),
            )}
          </WorkLogList>
        </div>
      )}
    </WorkLogBlock>
  );
}

function StreamingTurnHeader({
  message,
  activity,
  compact,
}: {
  message: SessionMessage;
  activity?: SessionActivity | null;
  compact?: boolean;
}) {
  const activeTool = useMemo(
    () => [...message.toolCalls].reverse().find(t => t.status === "running" || t.status === "approved"),
    [message.toolCalls],
  );
  const activeMeta = useMemo(() => (activeTool ? parseToolMeta(activeTool) : null), [activeTool]);
  const activeToolSeconds = useElapsedSeconds(activeTool?.startedAt, activeTool?.completedAt, Boolean(activeTool));
  const completedCount = message.toolCalls.filter(t => t.status === "completed").length;
  const hasPending = message.toolCalls.some(t => t.status === "pending");
  const isCompacting = activity?.phase === "compacting";
  const isWaitingApproval = hasPending || activity?.phase === "waiting_approval";
  const workStartIso = activity?.startedAt ?? message.createdAt;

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

  const liveSubLabel =
    activeTool && activeMeta
      ? activeMeta.summary
        ? `${activeMeta.actionVerb} · ${activeMeta.summary}`
        : activeMeta.actionVerb
      : activity?.detail || (message.thinking ? lastThoughtPreview(message.thinking) : "等待模型流式返回…");

  const liveOutputTail = activeTool ? lastOutputLines(activeTool.output, compact ? 3 : 5) : "";
  const showSilentProcessWait = Boolean(activeTool) && !liveOutputTail && (activeToolSeconds ?? 0) >= 2;
  const silentWaitReason =
    activeMeta?.category === "command"
      ? `子进程正在执行，等待输出或退出… (${activeToolSeconds}s)`
      : activeMeta?.category === "mcp"
        ? `已发出 MCP 请求，等待 ${activeMeta.server ?? "服务端"} 响应… (${activeToolSeconds}s)`
        : `工具正在运行中，等待返回… (${activeToolSeconds}s)`;

  return (
    <div className="border-b border-[var(--border)]/60 pb-1.5 pt-0.5 select-none">
      <div className="flex min-h-6 min-w-0 items-center justify-between gap-2 px-1 text-[12px] leading-relaxed text-[var(--muted-foreground)] tabular-nums">
        <div className="flex min-w-0 items-center gap-1.5">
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
          {message.toolCalls.length > 0 && (
            <span className="shrink-0 font-mono-code text-[11px] text-[var(--muted-foreground)]/75">
              ({completedCount}/{message.toolCalls.length})
            </span>
          )}
        </div>
      </div>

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

      {activeTool && (liveOutputTail || showSilentProcessWait) && (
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
  );
}

export function getAssistantCopyText(message: SessionMessage): string {
  return deriveAssistantTurnStages(message).copyText;
}

export function AssistantTurnView({
  message,
  activity,
  compact = false,
}: {
  message: SessionMessage;
  activity?: SessionActivity | null;
  compact?: boolean;
}) {
  const derived = useMemo(() => deriveAssistantTurnStages(message), [message]);
  const isStreaming = message.status === "streaming";
  const hasFoldError = derived.foldedErrorCount > 0;
  const hasFoldPending = derived.foldedPendingCount > 0;
  const hasFoldInterrupted = derived.foldedInterruptedCount > 0 || message.status === "interrupted";

  const userToggledRef = useRef(false);
  const [foldExpanded, setFoldExpanded] = useState<boolean>(
    () => hasFoldError || hasFoldPending,
  );

  useEffect(() => {
    if (userToggledRef.current) return;
    if (hasFoldError || hasFoldPending) setFoldExpanded(true);
    else if (!isStreaming) setFoldExpanded(false);
  }, [isStreaming, hasFoldError, hasFoldPending]);

  // Build T3 Code TurnFold disclosure label (e.g. "已执行 1m 18s · 24 项操作 · 18 段进展")
  const foldTitleParts: string[] = [];
  if (message.status === "interrupted") {
    foldTitleParts.push("已中断执行过程");
  } else if (derived.foldedToolCount > 0) {
    foldTitleParts.push(`已完成 ${derived.foldedToolCount} 项操作`);
  } else if (derived.foldedTextStageCount > 0) {
    foldTitleParts.push(`执行过程`);
  } else if (derived.foldedHasThinking) {
    foldTitleParts.push("已思考");
  }

  if (derived.foldedTextStageCount > 0) {
    foldTitleParts.push(`${derived.foldedTextStageCount} 段阶段说明`);
  }
  if (derived.foldedErrorCount > 0) {
    foldTitleParts.push(`${derived.foldedErrorCount} 项异常`);
  } else if (derived.foldedPendingCount > 0) {
    foldTitleParts.push("等待确认");
  } else if (derived.foldedInterruptedCount > 0 && message.status !== "interrupted") {
    foldTitleParts.push(`${derived.foldedInterruptedCount} 项已中断`);
  }

  const foldHeaderTitle = foldTitleParts.join(" · ") || "执行过程";

  // Build inline digest for collapsed TurnFold
  const foldedTools = useMemo(
    () =>
      derived.foldedStages.flatMap(st =>
        st.kind === "work-group" ? st.items : [],
      ),
    [derived.foldedStages],
  );
  const foldDigest = useMemo(() => summarizeWorkItems(foldedTools), [foldedTools]);

  return (
    <div className={cn("flex min-w-0 flex-col", compact ? "gap-1.5" : "gap-2")}>
      {/* STREAMING TURN: Working header + chronologically segmented live stages */}
      {isStreaming && (
        <>
          <StreamingTurnHeader message={message} activity={activity} compact={compact} />
          {derived.visibleStages.length > 0 && (
            <div className={cn("flex min-w-0 flex-col", compact ? "gap-2" : "gap-2.5")}>
              {derived.visibleStages.map(stage =>
                stage.kind === "text" ? (
                  <div key={stage.id} className={compact ? "[&_.hoa-markdown]:text-[12px]" : undefined}>
                    <RichMarkdown content={stage.text} />
                  </div>
                ) : (
                  <StageWorkGroup key={stage.id} stage={stage} compact={compact} />
                ),
              )}
            </div>
          )}
        </>
      )}

      {/* SETTLED TURN: T3 Code TurnFold disclosure + cleanly separated visible final reply */}
      {!isStreaming && derived.canFold && (
        <WorkLogBlock layout="standalone">
          <WorkLogButton
            aria-expanded={foldExpanded}
            onClick={() => {
              userToggledRef.current = true;
              setFoldExpanded(v => !v);
            }}
            icon={
              hasFoldError ? (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              ) : hasFoldPending ? (
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              ) : hasFoldInterrupted ? (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400/85" />
              ) : derived.foldedToolCount === 0 && derived.foldedHasThinking ? (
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
                    hasFoldError
                      ? "text-rose-400"
                      : hasFoldPending || hasFoldInterrupted
                        ? "text-amber-400"
                        : "text-[var(--muted-foreground)] group-hover/timeline-row:text-[var(--foreground)]",
                  )}
                >
                  {foldHeaderTitle}
                </span>
                {foldDigest && !foldExpanded && (
                  <span className="min-w-0 truncate font-mono-code text-[11px] text-[var(--muted-foreground)]/65">
                    — {foldDigest}
                  </span>
                )}
              </span>
            }
            trailing={
              <span className="flex shrink-0 items-center gap-1.5 pl-2 text-[var(--muted-foreground)]/70">
                {message.createdAt && message.updatedAt && (
                  <ElapsedTimer startedAt={message.createdAt} completedAt={message.updatedAt} className="text-[10.5px]" />
                )}
                {foldExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                )}
              </span>
            }
          />

          {foldExpanded && (
            <div className="mt-1">
              <WorkLogList>
                <div className="flex flex-col gap-2 py-0.5">
                  {derived.foldedStages.map(stage =>
                    stage.kind === "text" ? (
                      <div
                        key={stage.id}
                        className="rounded-lg bg-[var(--surface)]/55 px-2.5 py-1.5 border border-[var(--border)]/60"
                      >
                        <RichMarkdown content={stage.text} className="hoa-stage-prose" />
                      </div>
                    ) : (
                      <StageWorkGroup key={stage.id} stage={stage} compact={compact} inlineItems />
                    ),
                  )}
                </div>
              </WorkLogList>
            </div>
          )}
        </WorkLogBlock>
      )}

      {/* SETTLED VISIBLE STAGES (terminal final answer + any retained substantive answer / trailing work) */}
      {!isStreaming && derived.visibleStages.length > 0 && (
        <div className={cn("flex min-w-0 flex-col", compact ? "gap-2" : "gap-2.5")}>
          {derived.visibleStages.map(stage =>
            stage.kind === "text" ? (
              <div key={stage.id} className={compact ? "[&_.hoa-markdown]:text-[12px]" : undefined}>
                <RichMarkdown content={stage.text} />
              </div>
            ) : (
              <StageWorkGroup key={stage.id} stage={stage} compact={compact} />
            ),
          )}
        </div>
      )}
    </div>
  );
}
