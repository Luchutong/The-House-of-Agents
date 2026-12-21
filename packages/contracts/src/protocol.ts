export type AgentType = "claude-code" | "codex";

export type ModelProtocol =
  | "anthropic-messages"
  | "openai-responses"
  | "openai-chat-completions";

export type AuthScheme = "api-key" | "bearer";

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type SessionStatus =
  | "idle"
  | "running"
  | "waiting_approval"
  | "completed_unread"
  | "error";

export type ApprovalMode = "manual" | "auto-edits" | "auto";

export interface ProtocolCompatibilityResult {
  compatible: boolean;
  reason?: string;
}

/**
 * First-version direct protocol compatibility rules (per docs/design.md Section 4):
 * - Claude Code uses Anthropic Messages API natively.
 * - Codex CLI 0.179.0 requires OpenAI Responses API (`wire_api = "responses"`);
 *   `wire_api = "chat"` is rejected at startup without a local protocol translator.
 */
export function checkAgentProtocolCompatibility(
  agentType: AgentType,
  protocol: ModelProtocol,
): ProtocolCompatibilityResult {
  if (agentType === "claude-code") {
    if (protocol === "anthropic-messages") {
      return { compatible: true };
    }
    return {
      compatible: false,
      reason: `Claude Code requires Anthropic Messages protocol; "${protocol}" is not directly supported without a protocol translator.`,
    };
  }

  if (agentType === "codex") {
    if (protocol === "openai-responses") {
      return { compatible: true };
    }
    if (protocol === "openai-chat-completions") {
      return {
        compatible: false,
        reason:
          "Codex CLI requires OpenAI Responses API (wire_api=responses); Chat Completions endpoints are not directly compatible in v1.",
      };
    }
    return {
      compatible: false,
      reason: `Codex requires OpenAI Responses protocol; "${protocol}" is not directly supported.`,
    };
  }

  return { compatible: false, reason: `Unsupported agent type: ${String(agentType)}` };
}

export const SUPPORTED_REASONING_EFFORTS: Record<AgentType, readonly ReasoningEffort[]> = {
  "claude-code": ["low", "medium", "high", "xhigh", "max"],
  codex: ["low", "medium", "high", "xhigh", "max"],
};
