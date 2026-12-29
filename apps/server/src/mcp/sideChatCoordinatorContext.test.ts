import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildSideChatCoordinatorContext } from "./sideChatCoordinatorContext.ts";

describe("buildSideChatCoordinatorContext", () => {
  it("injects parentThreadId, incremental read/steer workflow, and configured escalation experts", () => {
    const context = buildSideChatCoordinatorContext({
      parentThreadId: ThreadId.make("thread-main-1"),
      settings: {
        providerInstances: {
          ...DEFAULT_SERVER_SETTINGS.providerInstances,
          [ProviderInstanceId.make("claude-deepseek")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            displayName: "Claude (DeepSeek)",
            role: "primary",
            enabled: true,
          },
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Sub",
            role: "escalation",
            enabled: true,
            escalationDefaults: {
              model: "gpt-5.4",
              description: "Heap pwn & crypto proofs",
            },
          },
          [ProviderInstanceId.make("antigravity")]: {
            driver: ProviderDriverKind.make("antigravity"),
            displayName: "Antigravity Sub",
            enabled: true,
          },
          [ProviderInstanceId.make("codex-off")]: {
            driver: ProviderDriverKind.make("codex"),
            role: "escalation",
            enabled: false,
          },
        },
      },
    });

    expect(context).toContain("thread-main-1");
    expect(context).toContain('view: "activity"');
    expect(context).toContain('isolation: "shared"');
    expect(context).toContain('mcpScope: "none"');
    expect(context).toContain('mode: "steer"');
    expect(context).toContain(
      "`codex` (Codex Sub, driver: codex; preferred model: `gpt-5.4`, specialty: Heap pwn & crypto proofs)",
    );
    expect(context).toContain("`antigravity` (Antigravity Sub, driver: antigravity)");
    expect(context).not.toContain("claude-deepseek");
    expect(context).not.toContain("codex-off");
  });
});
