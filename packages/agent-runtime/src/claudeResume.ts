/**
 * Claude Code transcript resume helpers adapted from T3 Code
 * (MIT License, Copyright (c) 2026 T3 Tools Inc., apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface ClaudeHistoryMessage {
  readonly type: string;
  readonly uuid: string;
  readonly isQueuedCommand?: unknown;
  readonly message: { readonly content: unknown; readonly model?: unknown };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The placeholder reply Claude CLI records for a failed API request.
 * When a transcript ends on a synthetic failed request, we must not set
 * CLAUDE_CODE_RESUME_INTERRUPTED_TURN so the CLI does not replay it twice.
 */
export function claudeHistoryEndsOnFailedRequest(messages: ReadonlyArray<ClaudeHistoryMessage>): boolean {
  const last = messages.at(-1);
  return last?.type === "assistant" && last.message.model === "<synthetic>";
}

/**
 * Claude's interactive reply-on-resume strips native abort rows before querying
 * the saved history. Returns the exclusive end index prior to trailing user
 * interrupt markers and their rejected tool_result row.
 */
export function claudeMessagesBeforeTrailingAborts(messages: ReadonlyArray<ClaudeHistoryMessage>): number {
  let end = messages.length;
  let toolInterrupted = false;
  while (end > 0) {
    const message = messages[end - 1]!;
    const content = message.message.content;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (message.type !== "user" || !Array.isArray(blocks) || blocks.length === 0) break;
    const stop = blocks.every(
      (block: unknown) =>
        isObject(block) &&
        block.type === "text" &&
        (block.text === "[Request interrupted by user]" ||
          block.text === "[Request interrupted by user for tool use]"),
    );
    if (stop) {
      toolInterrupted ||= blocks.some(
        (block: unknown) =>
          isObject(block) && block.text === "[Request interrupted by user for tool use]",
      );
      end--;
      continue;
    }
    if (
      toolInterrupted &&
      blocks.every(
        (block: unknown) =>
          isObject(block) &&
          block.type === "tool_result" &&
          block.is_error === true &&
          typeof block.content === "string" &&
          block.content.startsWith("The user doesn't want to proceed with this tool use."),
      )
    ) {
      end--;
      continue;
    }
    break;
  }
  return end;
}

/**
 * Computes the `--resume-session-at` message UUID when a transcript ends with
 * trailing interrupt/abort rows. Returns `undefined` when the transcript ends
 * cleanly so normal `--resume <sessionId>` runs unchanged.
 */
export function claudeResumeSessionAt(messages: ReadonlyArray<ClaudeHistoryMessage>): string | undefined {
  let end = claudeMessagesBeforeTrailingAborts(messages);
  if (end === messages.length) return undefined;
  // A steer taken mid-turn is stored only as a queued_command attachment, so the CLI cannot resume at it.
  while (end > 0 && messages[end - 1]!.isQueuedCommand === true) end--;
  return messages[end - 1]?.uuid;
}

export function findClaudeSessionTranscriptPath(claudeConfigDir: string, sessionId: string): string | null {
  if (!sessionId || /[\\/]/.test(sessionId)) return null;
  const projectsDir = join(claudeConfigDir, "projects");
  if (!existsSync(projectsDir)) return null;
  const targetName = `${sessionId}.jsonl`;
  try {
    for (const entry of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = join(projectsDir, entry.name, targetName);
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    return null;
  }
  return null;
}

export function readClaudeTranscriptMessages(claudeConfigDir: string, sessionId: string): ClaudeHistoryMessage[] {
  const transcriptPath = findClaudeSessionTranscriptPath(claudeConfigDir, sessionId);
  if (!transcriptPath) return [];
  let raw: string;
  try {
    raw = readFileSync(transcriptPath, "utf8");
  } catch {
    return [];
  }
  const messages: ClaudeHistoryMessage[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(entry)) continue;
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    if (entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true) continue;
    if (typeof entry.uuid !== "string" || !isObject(entry.message)) continue;
    messages.push({
      type: entry.type,
      uuid: entry.uuid,
      ...(entry.isQueuedCommand !== undefined ? { isQueuedCommand: entry.isQueuedCommand } : {}),
      message: {
        content: entry.message.content,
        ...(entry.message.model !== undefined ? { model: entry.message.model } : {}),
      },
    });
  }
  return messages;
}

export interface ClaudeResumeOptions {
  readonly resumeSessionAt?: string;
  readonly endsOnFailedRequest: boolean;
}

export function resolveClaudeResumeOptions(claudeConfigDir: string, sessionId: string): ClaudeResumeOptions {
  const history = readClaudeTranscriptMessages(claudeConfigDir, sessionId);
  if (history.length === 0) return { endsOnFailedRequest: false };
  const endsOnFailedRequest = claudeHistoryEndsOnFailedRequest(history);
  const resumeSessionAt = claudeResumeSessionAt(history);
  return {
    ...(resumeSessionAt ? { resumeSessionAt } : {}),
    endsOnFailedRequest,
  };
}
