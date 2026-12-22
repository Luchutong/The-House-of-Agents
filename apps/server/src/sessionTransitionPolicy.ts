/**
 * Session runtime transition policy adapted from T3 Code
 * (MIT License, Copyright (c) 2026 T3 Tools Inc., apps/server/src/orchestration-v2/ProviderSessionTransitionPolicy.ts).
 */
import type * as C from "@hoa/contracts";

export type SessionTransition =
  | { readonly type: "reuse" }
  | { readonly type: "restart_and_resume" }
  | { readonly type: "create_fresh"; readonly reason: string };

export interface SessionTransitionInput {
  readonly currentAgentType: C.AgentType;
  readonly targetAgentType: C.AgentType;
  readonly providerChanged: boolean;
  readonly runtimeAlive: boolean;
  readonly signatureMatches: boolean;
}

/**
 * Classifies how the runtime should transition for the next turn:
 * - `reuse`: keep the warm live process and full in-memory context (e.g., after normal completion or graceful interrupt).
 * - `restart_and_resume`: restart the CLI process while preserving `nativeSessionId` (`--resume` / `thread/resume`).
 * - `create_fresh`: drop `nativeSessionId` ONLY when switching agents or incompatible API providers.
 */
export function decideSessionTransition(input: SessionTransitionInput): SessionTransition {
  if (input.currentAgentType !== input.targetAgentType) {
    return { type: "create_fresh", reason: "agent_changed" };
  }
  if (input.providerChanged) {
    return { type: "create_fresh", reason: "provider_changed" };
  }
  if (input.runtimeAlive && input.signatureMatches) {
    return { type: "reuse" };
  }
  return { type: "restart_and_resume" };
}

/**
 * Enforces T3 Code's context-preservation invariant on turn completion:
 * - Clean completions and user interrupts (Stop / Promote) NEVER wipe `nativeSessionId`.
 * - Only an unexpected process crash (`!runtimeAlive`) with a truncated in-flight tool call
 *   resets `nativeSessionId` so a half-written `tool_use` cannot poison subsequent resumes.
 */
export function shouldResetNativeSessionOnFinish(input: {
  readonly outcome: "completed" | "interrupted" | "error";
  readonly runtimeAlive: boolean;
  readonly hadTruncatedToolCall: boolean;
}): boolean {
  return input.outcome === "error" && !input.runtimeAlive && input.hadTruncatedToolCall;
}
