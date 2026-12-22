/**
 * Graceful turn interruption & settlement control adapted from T3 Code
 * (MIT License, Copyright (c) 2026 T3 Tools Inc., apps/server/src/orchestration-v2/ProviderTurnControlService.ts).
 */
import type { AgentTransport } from "@hoa/agent-runtime";

export const DEFAULT_INTERRUPT_CONFIRMATION_TIMEOUT_MS = 5000;

export type InterruptTurnOutcome =
  | { readonly kind: "settled_live" }
  | { readonly kind: "unresponsive" }
  | { readonly kind: "stopped" };

export interface InterruptTurnControlInput {
  readonly transport: AgentTransport;
  readonly isStopping: () => boolean;
  readonly awaitTurnSettled: Promise<void>;
  readonly timeoutMs: number;
  readonly stopProcess: boolean;
  readonly stopRuntime: () => Promise<unknown>;
}

/**
 * Sends a graceful `interrupt()` to the live agent process and awaits native turn
 * settlement (`turn_completed`) within `timeoutMs`.
 *
 * - When `stopProcess` is `false` and the transport settles cleanly while staying alive,
 *   the warm process and its full in-memory context are preserved with zero restart.
 * - If the transport fails to interrupt or does not confirm settlement within `timeoutMs`,
 *   falls back to `stopRuntime()` while leaving `nativeSessionId` intact for `--resume`.
 */
export async function interruptTurnAndAwaitSettled(
  input: InterruptTurnControlInput,
): Promise<InterruptTurnOutcome> {
  if (input.stopProcess || input.isStopping() || !input.transport.getPid()) {
    await input.transport.interrupt().catch(() => {});
    await input.stopRuntime();
    return { kind: "stopped" };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let graceful = false;
  try {
    const timeout = new Promise<"timeout">(resolve => {
      timer = setTimeout(() => resolve("timeout"), input.timeoutMs);
    });
    const interrupted = (async () => {
      try {
        await input.transport.interrupt();
        await input.awaitTurnSettled;
        return "done" as const;
      } catch {
        return "failed" as const;
      }
    })();
    const winner = await Promise.race([interrupted, timeout]);
    graceful = winner === "done" && Boolean(input.transport.getPid()) && !input.isStopping();
  } finally {
    clearTimeout(timer);
  }

  if (graceful) {
    return { kind: "settled_live" };
  }

  await input.stopRuntime();
  return { kind: "unresponsive" };
}
