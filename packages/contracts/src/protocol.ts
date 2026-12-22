export type AgentType = "claude-code" | "codex";

export type ModelProtocol =
  | "anthropic-messages"
  | "openai-responses"
  | "openai-chat-completions";

export type AuthScheme = "api-key" | "bearer";

export const ALL_REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type ReasoningEffort = (typeof ALL_REASONING_EFFORTS)[number];

export interface ReasoningEffortProfile {
  /** Profile identifier for diagnostics/tests */
  id: string;
  /** Vendor / model family label */
  label: string;
  /** Whether the model supports adjustable reasoning effort */
  supportsReasoning: boolean;
  /** Officially supported effort levels (ordered lowest -> highest, compatible with the active CLI) */
  efforts: readonly ReasoningEffort[];
  /** Official default effort level for this model */
  defaultEffort: ReasoningEffort;
  /** Concise human-readable explanation of official effort behavior */
  note: string;
  /** True when tiers come from an explicit per-connection user override */
  isCustom?: boolean;
}

export interface ResolveModelReasoningInput {
  agentType: AgentType;
  modelId?: string | null;
  baseUrl?: string | null;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: readonly ReasoningEffort[] | null;
  defaultReasoningEffort?: ReasoningEffort | null;
}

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

/**
 * Hard CLI-level effort capabilities:
 * - Claude Code CLI (`claude --effort`) accepts `low | medium | high | xhigh | max`.
 * - Codex CLI (`codex app-server` turn/start) accepts any model-advertised effort string.
 */
export const SUPPORTED_REASONING_EFFORTS: Record<AgentType, readonly ReasoningEffort[]> = {
  "claude-code": ["low", "medium", "high", "xhigh", "max"],
  codex: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
};

const EFFORT_RANK: Record<ReasoningEffort, number> = {
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
};

function sortAndFilterEfforts(
  efforts: readonly ReasoningEffort[],
  agentType: AgentType,
): ReasoningEffort[] {
  const allowed = new Set<ReasoningEffort>(SUPPORTED_REASONING_EFFORTS[agentType]);
  const unique = new Set<ReasoningEffort>();
  for (const effort of efforts) {
    if (allowed.has(effort)) unique.add(effort);
  }
  return [...unique].sort((a, b) => EFFORT_RANK[a] - EFFORT_RANK[b]);
}

function normalizeModelSlug(modelId: string | null | undefined): string {
  const raw = (modelId ?? "").trim().toLowerCase();
  if (!raw) return "";
  const withoutContext = raw.replace(/\[[^\]]*\]$/, "");
  const segments = withoutContext.split("/").filter(Boolean);
  return segments.at(-1) ?? withoutContext;
}

function buildProfile(
  agentType: AgentType,
  spec: {
    id: string;
    label: string;
    supportsReasoning: boolean;
    efforts: readonly ReasoningEffort[];
    defaultEffort: ReasoningEffort;
    note: string;
    isCustom?: boolean;
  },
): ReasoningEffortProfile {
  if (!spec.supportsReasoning) {
    return {
      id: spec.id,
      label: spec.label,
      supportsReasoning: false,
      efforts: [],
      defaultEffort: "medium",
      note: spec.note,
      ...(spec.isCustom ? { isCustom: true } : {}),
    };
  }
  const filtered = sortAndFilterEfforts(spec.efforts, agentType);
  if (filtered.length === 0) {
    return {
      id: spec.id,
      label: spec.label,
      supportsReasoning: false,
      efforts: [],
      defaultEffort: "medium",
      note: "当前 Agent CLI 不支持该模型的思考强度档位",
      ...(spec.isCustom ? { isCustom: true } : {}),
    };
  }
  const defaultEffort = normalizeReasoningEffort(spec.defaultEffort, {
    id: spec.id,
    label: spec.label,
    supportsReasoning: true,
    efforts: filtered,
    defaultEffort: filtered[0]!,
    note: spec.note,
  });
  return {
    id: spec.id,
    label: spec.label,
    supportsReasoning: true,
    efforts: filtered,
    defaultEffort,
    note: spec.note,
    ...(spec.isCustom ? { isCustom: true } : {}),
  };
}

/**
 * Resolve the official model-aware reasoning effort profile for a given Agent CLI + ModelConnection.
 * Priority:
 *   1. Explicit `supportsReasoning === false` disables effort selection.
 *   2. Explicit per-connection `supportedReasoningEfforts` override (intersected with CLI capability).
 *   3. Official vendor/model preset matched by modelId & baseUrl.
 *   4. Conservative generic fallback (`low | medium | high`) rather than blindly exposing all 5/7 tiers.
 */
export function resolveModelReasoningProfile(input: ResolveModelReasoningInput): ReasoningEffortProfile {
  const { agentType } = input;
  if (input.supportsReasoning === false) {
    return buildProfile(agentType, {
      id: "disabled",
      label: "未启用思考",
      supportsReasoning: false,
      efforts: [],
      defaultEffort: "medium",
      note: "当前模型连接已关闭思考强度调节（可在设置 → 模型连接中开启）",
    });
  }

  if (input.supportedReasoningEfforts && input.supportedReasoningEfforts.length > 0) {
    return buildProfile(agentType, {
      id: "custom",
      label: "自定义档位",
      supportsReasoning: true,
      efforts: input.supportedReasoningEfforts,
      defaultEffort: input.defaultReasoningEffort ?? input.supportedReasoningEfforts[0]!,
      note: "已使用该模型连接的自定义思考强度档位",
      isCustom: true,
    });
  }

  const slug = normalizeModelSlug(input.modelId);
  const fullModel = (input.modelId ?? "").trim().toLowerCase();
  const host = (input.baseUrl ?? "").trim().toLowerCase();
  const withExplicitDefault = (profile: ReasoningEffortProfile): ReasoningEffortProfile => {
    if (
      input.defaultReasoningEffort &&
      profile.supportsReasoning &&
      profile.efforts.includes(input.defaultReasoningEffort)
    ) {
      return { ...profile, defaultEffort: input.defaultReasoningEffort };
    }
    return profile;
  };

  // 1. DeepSeek (api-docs.deepseek.com): low / high (default) / max (+ none on OpenAI API).
  //    medium and xhigh are silently mapped to high by DeepSeek servers.
  if (slug.startsWith("deepseek") || fullModel.includes("deepseek") || host.includes("deepseek.com")) {
    return withExplicitDefault(buildProfile(agentType, {
      id: "deepseek",
      label: "DeepSeek",
      supportsReasoning: true,
      efforts: agentType === "codex" ? ["none", "low", "high", "max"] : ["low", "high", "max"],
      defaultEffort: "high",
      note:
        agentType === "codex"
          ? "DeepSeek 官方档位：关闭 / 低 / 高(默认) / 最大（medium、xhigh 均会映射为 high）"
          : "DeepSeek 官方档位：低 / 高(默认) / 最大（medium、xhigh 均会映射为 high）",
    }));
  }

  // 2. Anthropic Claude (docs.anthropic.com)
  if (slug.startsWith("claude-") || fullModel.includes("anthropic/claude")) {
    if (/^claude-3(?:[.-]|$)/.test(slug)) {
      return buildProfile(agentType, {
        id: "claude-3",
        label: "Claude 3",
        supportsReasoning: false,
        efforts: [],
        defaultEffort: "medium",
        note: "Claude 3 系列不支持 output_config.effort 分档控制",
      });
    }
    if (/^claude-(?:opus|sonnet)-(?:5|4[.-][789])/.test(slug)) {
      const isGen5 = /^claude-(?:opus|sonnet)-5/.test(slug);
      return withExplicitDefault(buildProfile(agentType, {
        id: "claude-flagship-5tier",
        label: "Anthropic Claude",
        supportsReasoning: true,
        efforts: ["low", "medium", "high", "xhigh", "max"],
        defaultEffort: isGen5 ? "medium" : "high",
        note: isGen5
          ? "Anthropic 官方 5 档：低 / 中(默认) / 高 / 极高 / 最大"
          : "Anthropic 官方 5 档：低 / 中 / 高(默认) / 极高 / 最大",
      }));
    }
    if (/^claude-(?:opus|sonnet)-4[.-]6/.test(slug)) {
      return withExplicitDefault(buildProfile(agentType, {
        id: "claude-4.6",
        label: "Anthropic Claude 4.6",
        supportsReasoning: true,
        efforts: ["low", "medium", "high", "max"],
        defaultEffort: "high",
        note: "Anthropic Claude 4.6 官方 4 档：低 / 中 / 高(默认) / 最大（不含 xhigh）",
      }));
    }
    return withExplicitDefault(buildProfile(agentType, {
      id: "claude-4.5",
      label: "Anthropic Claude",
      supportsReasoning: true,
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
      note: "Anthropic Claude 4.x 官方 3 档：低 / 中 / 高(默认)",
    }));
  }

  // 3. OpenAI / Codex (platform.openai.com)
  if (/^(?:o1|o3|o4)(?:[.-]|$)/.test(slug) || /^gpt-5(?:\.1)?-(?:codex-)?mini(?:[.-]|$)/.test(slug)) {
    return withExplicitDefault(buildProfile(agentType, {
      id: "openai-3tier",
      label: "OpenAI",
      supportsReasoning: true,
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      note: "OpenAI 官方 3 档：低 / 中(默认) / 高",
    }));
  }
  if (/^gpt-6(?:[.-]|$)/.test(slug)) {
    return withExplicitDefault(buildProfile(agentType, {
      id: "openai-gpt6",
      label: "OpenAI GPT-6",
      supportsReasoning: true,
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "medium",
      note: "OpenAI GPT-6 档位：低 / 中(默认) / 高 / 极高 / 最大",
    }));
  }
  if (/^gpt-(?:5\.[2-9]|5\.1-codex-max)/.test(slug)) {
    const supportsNone = /^gpt-5\.[12](?!.*codex)/.test(slug) && agentType === "codex";
    return withExplicitDefault(buildProfile(agentType, {
      id: "openai-codex-xhigh",
      label: "OpenAI Codex",
      supportsReasoning: true,
      efforts: supportsNone ? ["none", "low", "medium", "high", "xhigh"] : ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
      note: supportsNone
        ? "OpenAI 官方档位：关闭 / 低 / 中(默认) / 高 / 极高"
        : "OpenAI Codex 官方 4 档：低 / 中(默认) / 高 / 极高（无 max）",
    }));
  }
  if (/^gpt-5(?:\.1)?(?:[.-]|$)/.test(slug)) {
    const isCodex = slug.includes("codex");
    return withExplicitDefault(buildProfile(agentType, {
      id: isCodex ? "openai-gpt5-codex" : "openai-gpt5",
      label: "OpenAI GPT-5",
      supportsReasoning: true,
      efforts: isCodex ? ["low", "medium", "high"] : ["minimal", "low", "medium", "high"],
      defaultEffort: "medium",
      note: isCodex
        ? "OpenAI GPT-5 Codex 官方 3 档：低 / 中(默认) / 高"
        : "OpenAI GPT-5 官方档位：极低 / 低 / 中(默认) / 高",
    }));
  }

  // 4. Kimi / Moonshot (platform.moonshot.cn)
  if (slug.startsWith("kimi-") || host.includes("moonshot.cn") || host.includes("moonshot.ai") || host.includes("kimi.com")) {
    if (/^kimi-k3/.test(slug)) {
      return withExplicitDefault(buildProfile(agentType, {
        id: "kimi-k3",
        label: "Kimi K3",
        supportsReasoning: true,
        efforts: ["low", "high", "max"],
        defaultEffort: "max",
        note: "Kimi K3 官方 3 档：低 / 高 / 最大(默认)（Preserved Thinking 始终开启）",
      }));
    }
    return withExplicitDefault(buildProfile(agentType, {
      id: "kimi-k2",
      label: "Kimi",
      supportsReasoning: true,
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
      note: "Kimi 官方思考档位：低 / 中 / 高(默认)",
    }));
  }

  // 5. Zhipu GLM (open.bigmodel.cn)
  if (slug.startsWith("glm-") || host.includes("bigmodel.cn") || host.includes("z.ai")) {
    if (/^glm-5/.test(slug)) {
      return withExplicitDefault(buildProfile(agentType, {
        id: "zhipu-glm-5",
        label: "智谱 GLM-5",
        supportsReasoning: true,
        efforts: ["low", "medium", "high"],
        defaultEffort: "high",
        note: "智谱 GLM-5 官方 3 档：低 / 中 / 高(默认)",
      }));
    }
    return withExplicitDefault(buildProfile(agentType, {
      id: "zhipu-glm-4",
      label: "智谱 GLM-4",
      supportsReasoning: true,
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      note: "智谱 GLM-4 混合思考档位：低 / 中(默认) / 高",
    }));
  }

  // 6. Alibaba DashScope Qwen (help.aliyun.com)
  if (slug.startsWith("qwen") || slug.startsWith("qwq") || host.includes("dashscope.aliyuncs.com")) {
    if (/^qwen2(?:\.5)?-/.test(slug)) {
      return buildProfile(agentType, {
        id: "qwen-2.5",
        label: "Qwen 2.5",
        supportsReasoning: false,
        efforts: [],
        defaultEffort: "medium",
        note: "Qwen 2.5 系列不支持思考强度调节",
      });
    }
    if (/^qwen(?:4|3\.8)/.test(slug)) {
      return withExplicitDefault(buildProfile(agentType, {
        id: "qwen-flagship",
        label: "阿里百炼 Qwen 旗舰",
        supportsReasoning: true,
        efforts: ["low", "medium", "high", "xhigh", "max"],
        defaultEffort: "high",
        note: "阿里百炼旗舰官方 5 档：低 / 中 / 高(默认) / 极高 / 最大",
      }));
    }
    return withExplicitDefault(buildProfile(agentType, {
      id: "qwen-3",
      label: "阿里百炼 Qwen",
      supportsReasoning: true,
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      note: "阿里百炼 Qwen 官方 3 档：低 / 中(默认) / 高",
    }));
  }

  // 7. Volcengine Ark / Doubao Seed (volcengine.com)
  if (slug.startsWith("doubao") || slug.startsWith("ark-code") || host.includes("volces.com")) {
    return withExplicitDefault(buildProfile(agentType, {
      id: "volcengine-doubao",
      label: "火山方舟豆包",
      supportsReasoning: true,
      efforts: agentType === "codex" ? ["minimal", "low", "medium", "high"] : ["low", "medium", "high"],
      defaultEffort: "high",
      note:
        agentType === "codex"
          ? "火山方舟官方 4 档：极低 / 低 / 中 / 高(默认)（不含极高/最大）"
          : "火山方舟官方档位：低 / 中 / 高(默认)（不含极高/最大）",
    }));
  }

  // 8. MiniMax (platform.minimax.io)
  if (slug.startsWith("minimax-") || host.includes("minimax.cn") || host.includes("minimax.io")) {
    return withExplicitDefault(buildProfile(agentType, {
      id: "minimax",
      label: "MiniMax",
      supportsReasoning: true,
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "max",
      note: "MiniMax 官方 5 档：低 / 中 / 高 / 极高 / 最大(默认)",
    }));
  }

  // 9. Xiaomi MiMo
  if (slug.startsWith("mimo-") || host.includes("xiaomimimo.com")) {
    return withExplicitDefault(buildProfile(agentType, {
      id: "xiaomi-mimo",
      label: "Xiaomi MiMo",
      supportsReasoning: true,
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
      note: "小米 MiMo 思考档位：低 / 中 / 高(默认)",
    }));
  }

  // 10. Google Gemini
  if (slug.startsWith("gemini-")) {
    return withExplicitDefault(buildProfile(agentType, {
      id: "google-gemini",
      label: "Google Gemini",
      supportsReasoning: true,
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
      note: "Google Gemini 思考档位：低 / 中 / 高(默认)",
    }));
  }

  // 11. Conservative generic fallback
  return withExplicitDefault(buildProfile(agentType, {
    id: "generic",
    label: "通用模型",
    supportsReasoning: true,
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
    note: "默认通用 3 档：低 / 中(默认) / 高（可在「设置 → 模型连接」自定义档位）",
  }));
}

/**
 * Snap an arbitrary effort level to the closest officially supported tier in `profile`.
 * Preserves vendor semantics (e.g. on DeepSeek/Kimi's `low | high | max`, `medium` and `xhigh` both map to `high`).
 */
export function normalizeReasoningEffort(
  effort: ReasoningEffort | null | undefined,
  profile: ReasoningEffortProfile,
): ReasoningEffort {
  if (profile.efforts.length === 0) return profile.defaultEffort;
  if (effort && profile.efforts.includes(effort)) return effort;
  if (!effort) return profile.defaultEffort;

  // Match DeepSeek/Kimi official compatibility mapping: medium & xhigh -> high; minimal -> low.
  if (effort === "minimal" && profile.efforts.includes("low")) return "low";
  if ((effort === "medium" || effort === "xhigh") && profile.efforts.includes("high")) {
    return "high";
  }

  const targetRank = EFFORT_RANK[effort];
  let best = profile.efforts[0]!;
  let bestDist = Math.abs(EFFORT_RANK[best] - targetRank);
  for (const candidate of profile.efforts.slice(1)) {
    const dist = Math.abs(EFFORT_RANK[candidate] - targetRank);
    // Prefer higher tier on tie (matches medium -> high when only low/high exist).
    if (dist < bestDist || (dist === bestDist && EFFORT_RANK[candidate] > EFFORT_RANK[best])) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}
