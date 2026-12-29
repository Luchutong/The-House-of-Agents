import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  defaultProviderInstanceRole,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { BotIcon, RefreshCwIcon, SendIcon } from "lucide-react";
import { useState } from "react";

import { newMessageId } from "~/lib/utils";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useQuietThreadShell } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export function SideChatCoordinatorBar(props: {
  readonly parentRef: ScopedThreadRef;
  readonly sideChatRef: ScopedThreadRef;
  readonly canOperate: boolean;
}) {
  const { parentRef, sideChatRef, canOperate } = props;
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(parentRef.environmentId);
  const sideShell = useQuietThreadShell(sideChatRef);
  const parentShell = useQuietThreadShell(parentRef);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(parentRef.environmentId)) ?? [];
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [sending, setSending] = useState(false);
  const [escalateOpen, setEscalateOpen] = useState(false);
  const [mcpMode, setMcpMode] = useState<"none" | "inherit">("none");

  const configured = settings.providerInstances ?? {};
  const enabledProviders = providers.filter((provider) => provider.enabled);
  const escalationExperts = enabledProviders.filter((provider) => {
    const config = configured[provider.instanceId];
    const role = config?.role ?? defaultProviderInstanceRole(provider.driver);
    return role === "escalation";
  });
  const experts: ReadonlyArray<ServerProvider> =
    escalationExperts.length > 0 ? escalationExperts : enabledProviders;

  const dispatchSidePrompt = async (text: string) => {
    if (!canOperate || sending) return;
    setSending(true);
    const runtimeMode: RuntimeMode =
      sideShell?.runtimeMode ?? parentShell?.runtimeMode ?? settings.defaultRuntimeMode;
    const interactionMode: ProviderInteractionMode =
      sideShell?.interactionMode ?? parentShell?.interactionMode ?? "default";
    const result = await startTurn({
      environmentId: sideChatRef.environmentId,
      input: {
        threadId: sideChatRef.threadId,
        runtimeMode,
        interactionMode,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: [],
        },
      },
    });
    setSending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not send coordinator action`,
        description: thrownErrorMessage(error, m) ?? undefined,
      });
    }
  };

  const handleSyncMain = () => {
    void dispatchSidePrompt(
      `Use \`t3_thread_read({ threadId: "${parentRef.threadId}", view: "activity" })\` (using \`afterPosition\` if you already read earlier activity) to inspect the main thread's latest tool calls, progress, and current blocker. Give me a concise summary of where it stands.`,
    );
  };

  const handleEscalate = (expert: ServerProvider) => {
    setEscalateOpen(false);
    const config = configured[expert.instanceId];
    const preferredModel = config?.escalationDefaults?.model;
    const targetHint = preferredModel
      ? `providerInstanceId "${expert.instanceId}" with model "${preferredModel}"`
      : `providerInstanceId "${expert.instanceId}"`;
    const scopeNote =
      mcpMode === "none"
        ? `mcpScope: "none" (pure advisor reasoning without extra MCP tool overhead)`
        : `mcpScope: "inherit" (share this workspace's authorized MCP tools)`;
    void dispatchSidePrompt(
      `Read the main thread's latest activity via \`t3_thread_read({ threadId: "${parentRef.threadId}", view: "activity" })\`, distill the exact blocker into a compact, self-contained Problem Brief (goal, confirmed facts/files, critical snippet, failed attempts, exact question), and dispatch a subagent via \`delegate_task\` targeting ${targetHint} with \`isolation: "shared"\` and ${scopeNote}.`,
    );
  };

  const handleSteerMain = () => {
    void dispatchSidePrompt(
      `Distill our latest verified conclusion into a concise, actionable instruction and send it to the main thread via \`t3_thread_send({ threadId: "${parentRef.threadId}", mode: "steer", message: "..." })\` so it adjusts course without losing its running context.`,
    );
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 bg-muted/15 px-2.5 py-1.5">
      <SharedTooltipTrigger
        label={gt`Incrementally read the main thread's latest activity without pausing it.`}
        side="bottom"
        render={
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!canOperate || sending}
            onClick={handleSyncMain}
          >
            <RefreshCwIcon aria-hidden className={sending ? "size-3 animate-spin" : "size-3"} />
            <T>Sync main</T>
          </Button>
        }
      />

      <Popover open={escalateOpen} onOpenChange={setEscalateOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canOperate || sending || experts.length === 0}
            >
              <BotIcon aria-hidden className="size-3" />
              <T>Escalate</T>
            </Button>
          }
        />
        <PopoverPopup side="bottom" align="start" width="sm" aria-label={gt`Escalate to expert`}>
          <div className="grid gap-2.5">
            <div className="grid gap-0.5">
              <p className="text-xs font-medium text-foreground">
                <T>Abstract &amp; dispatch subagent</T>
              </p>
              <p className="text-2xs text-muted-foreground">
                <T>Side chat reads main activity and escalates without slowing the main thread.</T>
              </p>
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-md border border-border/70 bg-muted/30 p-0.5">
              <button
                type="button"
                className={
                  mcpMode === "none"
                    ? "rounded-sm bg-background px-2 py-1 text-2xs font-medium text-foreground shadow-xs"
                    : "rounded-sm px-2 py-1 text-2xs text-muted-foreground hover:text-foreground"
                }
                onClick={() => setMcpMode("none")}
              >
                <T>Advisor (no MCP)</T>
              </button>
              <button
                type="button"
                className={
                  mcpMode === "inherit"
                    ? "rounded-sm bg-background px-2 py-1 text-2xs font-medium text-foreground shadow-xs"
                    : "rounded-sm px-2 py-1 text-2xs text-muted-foreground hover:text-foreground"
                }
                onClick={() => setMcpMode("inherit")}
              >
                <T>Hands-on (shared MCP)</T>
              </button>
            </div>
            <div className="grid gap-1">
              {experts.map((expert) => {
                const config = configured[expert.instanceId];
                const label =
                  config?.displayName?.trim() || expert.displayName || expert.instanceId;
                const preferredModel = config?.escalationDefaults?.model;
                return (
                  <button
                    key={expert.instanceId}
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted/60"
                    onClick={() => handleEscalate(expert)}
                  >
                    <ProviderInstanceIcon
                      driverKind={expert.driver}
                      displayName={label}
                      accentColor={config?.accentColor}
                      size="compact"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {label}
                    </span>
                    {preferredModel ? (
                      <span className="max-w-28 truncate font-mono text-3xs text-muted-foreground">
                        {preferredModel}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </PopoverPopup>
      </Popover>

      <SharedTooltipTrigger
        label={gt`Inject the latest breakthrough conclusion into the main thread via steer.`}
        side="bottom"
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!canOperate || sending}
            onClick={handleSteerMain}
          >
            <SendIcon aria-hidden className="size-3" />
            <T>Steer main</T>
          </Button>
        }
      />
    </div>
  );
}
