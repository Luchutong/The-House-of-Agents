import {
  defaultProviderInstanceRole,
  type ServerProvider,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";

export interface SideChatCoordinatorContextInput {
  readonly parentThreadId: ThreadId;
  readonly settings: Pick<ServerSettings, "providerInstances">;
  readonly providers?: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "driver" | "displayName" | "enabled" | "status">
  >;
}

/**
 * Compact coordinator instructions injected into `/btw` side chats so they can observe the
 * running main thread incrementally, abstract blockers for frontier escalation subagents
 * (e.g. Codex / Antigravity), and steer conclusions back into the main thread without slowing it down.
 */
export function buildSideChatCoordinatorContext(input: SideChatCoordinatorContextInput): string {
  const configured = input.settings.providerInstances ?? {};
  const liveById = new Map(
    (input.providers ?? []).map((provider) => [provider.instanceId, provider]),
  );
  const expertLines: string[] = [];

  const candidateIds = new Set<string>([
    ...Object.keys(configured),
    ...(input.providers ?? []).map((provider) => provider.instanceId),
  ]);

  for (const instanceId of [...candidateIds].toSorted()) {
    const config = configured[instanceId as keyof typeof configured];
    const live = liveById.get(instanceId as ServerProvider["instanceId"]);
    const driver = config?.driver ?? live?.driver;
    if (driver === undefined) continue;
    const enabled = config?.enabled ?? live?.enabled ?? false;
    if (!enabled) continue;
    const role = config?.role ?? defaultProviderInstanceRole(driver);
    if (role !== "escalation") continue;
    const label = config?.displayName?.trim() || live?.displayName?.trim() || instanceId;
    const preferredModel = config?.escalationDefaults?.model;
    const specialty = config?.escalationDefaults?.description;
    const extras = [
      preferredModel ? `preferred model: \`${preferredModel}\`` : undefined,
      specialty ? `specialty: ${specialty}` : undefined,
    ]
      .filter((entry): entry is string => entry !== undefined)
      .join(", ");
    expertLines.push(
      `- \`${instanceId}\` (${label}, driver: ${driver}${extras ? `; ${extras}` : ""})`,
    );
  }

  const expertsSection =
    expertLines.length > 0
      ? `Available escalation experts (subscription tier):\n${expertLines.join("\n")}`
      : "Call `orchestrator_capabilities` to discover available escalation experts (e.g. Codex / Antigravity).";

  return [
    "<side_chat_coordinator>",
    `You are the asynchronous Side Chat Coordinator for main thread \`${input.parentThreadId}\`.`,
    "Do NOT ask the main thread to pause or summarize itself. Follow this workflow:",
    `1. Observe live progress incrementally: call \`t3_thread_read({ threadId: "${input.parentThreadId}", view: "activity" })\` (pass \`afterPosition\` on follow-up checks) to inspect the main thread's latest tool calls, errors, and blockers.`,
    '2. Abstract & Escalate when asked or when the main thread is stuck: distill a compact, self-contained Problem Brief (goal, confirmed facts & file paths, critical snippet, ruled-out dead ends, exact question) and call `delegate_task` targeting an escalation expert with `isolation: "shared"`.',
    '   - Use `mcpScope: "none"` for pure reasoning/math/crypto/logic advice (saves expert context & quota), or `mcpScope: "inherit"` (default) when the expert needs hands-on access to the workspace MCP tools.',
    `3. Inject breakthroughs back to main thread: once an actionable fix or insight is ready (and confirmed by the user when needed), send a concise instruction via \`t3_thread_send({ threadId: "${input.parentThreadId}", mode: "steer", message: "..." })\` (use \`mode: "queue"\` or \`"auto"\` if steering should wait).`,
    expertsSection,
    "</side_chat_coordinator>",
  ].join("\n");
}
