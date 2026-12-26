/*
 * Staged assistant turn timeline & T3 Code TurnFold classification
 * ported from T3 Code (packages/shared/src/turnFoldReplies.ts & MessagesTimeline.logic.ts,
 * MIT License, Copyright (c) 2026 T3 Tools Inc.) and adapted for The House of Agents.
 */
import type { MessageTimelineSegment, SessionMessage, ToolCallRecord } from "@hoa/contracts";

export type WorkStageItem =
  | {
      kind: "thinking";
      id: string;
      text: string;
      createdAt: string;
      updatedAt: string;
    }
  | {
      kind: "tool";
      id: string;
      tool: ToolCallRecord;
      createdAt: string;
    };

export type AssistantStage =
  | {
      kind: "text";
      id: string;
      text: string;
      createdAt: string;
      updatedAt: string;
    }
  | {
      kind: "work-group";
      id: string;
      items: WorkStageItem[];
      createdAt: string;
      completedAt?: string;
    };

export interface DerivedAssistantTurn {
  /** All chronological stages (interleaved narration text & grouped thinking/tool calls). */
  stages: AssistantStage[];
  /**
   * When settled (T3 Code TurnFold): intermediate stages before the final reply
   * (including interim narration texts, thinking traces, and tool calls) that fold
   * behind the single WorkDisclosure toggle row.
   */
  foldedStages: AssistantStage[];
  /**
   * Stages that stay visible outside the fold (the terminal assistant reply, plus any
   * retained substantive answer before a thin sign-off, plus any trailing work after
   * the final text such as an interrupted mid-tool turn).
   */
  visibleStages: AssistantStage[];
  /** Whether the turn has foldable intermediate work (settled turns only). */
  canFold: boolean;
  /** Summary counters for the folded section. */
  foldedToolCount: number;
  foldedErrorCount: number;
  foldedInterruptedCount: number;
  foldedPendingCount: number;
  foldedTextStageCount: number;
  foldedHasThinking: boolean;
  /** Clean text to copy (terminal reply when settled & segmented; otherwise full content). */
  copyText: string;
}

const RICH_STRUCTURE_RE = /(?:^#{1,6}\s+\S|^```|^\|.+\|\s*$)/m;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+\.)\s+\S/gm;
const MIN_ANSWER_LENGTH = 180;

/** T3 Code `isThinReply`: a short sign-off with no headings, code, tables, or real list. */
function isThinReply(text: string): boolean {
  return (
    text.length <= 260 &&
    !RICH_STRUCTURE_RE.test(text) &&
    (text.match(LIST_ITEM_RE)?.length ?? 0) < 2
  );
}

function buildChronologicalStages(message: SessionMessage): AssistantStage[] {
  const toolById = new Map(message.toolCalls.map(tc => [tc.id, tc]));
  const rawSegments: MessageTimelineSegment[] = message.segments ?? [];

  // Legacy message (persisted before `segments` existed): synthesize work-group + text
  if (rawSegments.length === 0) {
    const stages: AssistantStage[] = [];
    const workItems: WorkStageItem[] = [];
    if (message.thinking && message.thinking.trim()) {
      workItems.push({
        kind: "thinking",
        id: `${message.id}:thinking`,
        text: message.thinking,
        createdAt: message.createdAt,
        updatedAt: message.updatedAt,
      });
    }
    for (const tool of message.toolCalls) {
      workItems.push({
        kind: "tool",
        id: `tool:${tool.id}`,
        tool,
        createdAt: tool.startedAt ?? message.createdAt,
      });
    }
    if (workItems.length > 0) {
      stages.push({
        kind: "work-group",
        id: `${message.id}:work-0`,
        items: workItems,
        createdAt: workItems[0]!.createdAt,
        completedAt: message.status !== "streaming" ? message.updatedAt : undefined,
      });
    }
    if (message.content.trim()) {
      stages.push({
        kind: "text",
        id: `${message.id}:text-0`,
        text: message.content,
        createdAt: message.createdAt,
        updatedAt: message.updatedAt,
      });
    }
    return stages;
  }

  const stages: AssistantStage[] = [];
  const seenToolIds = new Set<string>();
  let workGroupIndex = 0;

  const pushWorkItem = (item: WorkStageItem) => {
    const last = stages.at(-1);
    if (last && last.kind === "work-group") {
      last.items.push(item);
      if (item.kind === "tool" && item.tool.completedAt) {
        last.completedAt = item.tool.completedAt;
      } else if (item.kind === "thinking") {
        last.completedAt = item.updatedAt;
      }
      return;
    }
    stages.push({
      kind: "work-group",
      id: `${message.id}:wg-${workGroupIndex++}`,
      items: [item],
      createdAt: item.createdAt,
      completedAt: item.kind === "tool" ? item.tool.completedAt : item.updatedAt,
    });
  };

  for (const seg of rawSegments) {
    if (seg.kind === "text") {
      if (!seg.text) continue;
      // Merge consecutive text segments only if they share the exact same id (never merge distinct stages)
      stages.push({
        kind: "text",
        id: seg.id,
        text: seg.text,
        createdAt: seg.createdAt,
        updatedAt: seg.updatedAt,
      });
    } else if (seg.kind === "thinking") {
      if (!seg.text.trim()) continue;
      pushWorkItem({
        kind: "thinking",
        id: seg.id,
        text: seg.text,
        createdAt: seg.createdAt,
        updatedAt: seg.updatedAt,
      });
    } else if (seg.kind === "tool") {
      const tool = toolById.get(seg.toolCallId);
      if (!tool || seenToolIds.has(tool.id)) continue;
      seenToolIds.add(tool.id);
      pushWorkItem({
        kind: "tool",
        id: seg.id,
        tool,
        createdAt: tool.startedAt ?? seg.createdAt,
      });
    }
  }

  // Catch any toolCalls that arrived without a matching segment entry (defensive)
  for (const tool of message.toolCalls) {
    if (seenToolIds.has(tool.id)) continue;
    seenToolIds.add(tool.id);
    pushWorkItem({
      kind: "tool",
      id: `tool:${tool.id}`,
      tool,
      createdAt: tool.startedAt ?? message.createdAt,
    });
  }

  // Defensive fallback if segments only had work items while legacy content exists without text segments
  if (!stages.some(s => s.kind === "text") && message.content.trim()) {
    stages.push({
      kind: "text",
      id: `${message.id}:text-fallback`,
      text: message.content,
      createdAt: message.createdAt,
      updatedAt: message.updatedAt,
    });
  }

  return stages;
}

export function deriveAssistantTurnStages(message: SessionMessage): DerivedAssistantTurn {
  const stages = buildChronologicalStages(message);

  // Locate the terminal non-empty assistant text stage
  let terminalTextIdx = -1;
  for (let i = stages.length - 1; i >= 0; i--) {
    const st = stages[i]!;
    if (st.kind === "text" && st.text.trim().length > 0) {
      terminalTextIdx = i;
      break;
    }
  }

  const copyText =
    terminalTextIdx >= 0
      ? (stages[terminalTextIdx] as Extract<AssistantStage, { kind: "text" }>).text
      : message.content;

  // T3 Code invariant: NEVER fold an active/streaming turn; show every stage interleaved in real time.
  if (message.status === "streaming") {
    return {
      stages,
      foldedStages: [],
      visibleStages: stages,
      canFold: false,
      foldedToolCount: 0,
      foldedErrorCount: 0,
      foldedInterruptedCount: 0,
      foldedPendingCount: 0,
      foldedTextStageCount: 0,
      foldedHasThinking: false,
      copyText: message.content || copyText,
    };
  }

  // Settled turn: determine which text stages stay visible outside the fold (T3 Code `selectRetainedTurnFoldAssistantIds`).
  const retainedIndices = new Set<number>();
  if (terminalTextIdx >= 0) {
    retainedIndices.add(terminalTextIdx);
    const terminalStage = stages[terminalTextIdx] as Extract<AssistantStage, { kind: "text" }>;
    // If the terminal reply is just a thin sign-off (e.g. "已完成"), retain the preceding substantive answer.
    if (isThinReply(terminalStage.text.trim())) {
      let workBetween = 0;
      for (let i = terminalTextIdx - 1; i >= 0; i--) {
        const candidate = stages[i]!;
        if (candidate.kind === "work-group") {
          const toolCount = candidate.items.filter(it => it.kind === "tool").length;
          workBetween += toolCount;
          if (workBetween > 1) break;
          continue;
        }
        if (candidate.text.trim().length >= MIN_ANSWER_LENGTH) {
          retainedIndices.add(i);
          break;
        }
      }
    }
  }

  const foldedStages: AssistantStage[] = [];
  const visibleStages: AssistantStage[] = [];

  for (let i = 0; i < stages.length; i++) {
    const stage = stages[i]!;
    // Everything AFTER the terminal text (e.g. an interrupted mid-tool execution) stays visible outside the fold
    if (terminalTextIdx >= 0 && i > terminalTextIdx) {
      visibleStages.push(stage);
      continue;
    }
    if (retainedIndices.has(i)) {
      visibleStages.push(stage);
      continue;
    }
    foldedStages.push(stage);
  }

  // If there is no terminal reply at all AND no work-groups (impossible unless empty), don't fold
  const hasRealWorkInFold = foldedStages.some(
    st => st.kind === "work-group" || (st.kind === "text" && st.text.trim().length > 0),
  );
  const canFold = foldedStages.length > 0 && hasRealWorkInFold;

  let foldedToolCount = 0;
  let foldedErrorCount = 0;
  let foldedInterruptedCount = 0;
  let foldedPendingCount = 0;
  let foldedTextStageCount = 0;
  let foldedHasThinking = false;

  for (const st of foldedStages) {
    if (st.kind === "text") {
      if (st.text.trim()) foldedTextStageCount += 1;
    } else {
      for (const item of st.items) {
        if (item.kind === "thinking") {
          foldedHasThinking = true;
        } else {
          foldedToolCount += 1;
          if (item.tool.status === "error" || item.tool.status === "denied") foldedErrorCount += 1;
          else if (item.tool.status === "interrupted") foldedInterruptedCount += 1;
          else if (item.tool.status === "pending") foldedPendingCount += 1;
        }
      }
    }
  }

  return {
    stages,
    foldedStages: canFold ? foldedStages : [],
    visibleStages: canFold ? visibleStages : stages,
    canFold,
    foldedToolCount,
    foldedErrorCount,
    foldedInterruptedCount,
    foldedPendingCount,
    foldedTextStageCount,
    foldedHasThinking,
    copyText,
  };
}
