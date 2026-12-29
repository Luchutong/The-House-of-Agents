import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { MessageResolver } from "~/i18n/messages";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function threadHandoffSendBlockReason(_shell: Pick<EnvironmentThreadShell, "handoff"> | null | undefined, _resolve?: MessageResolver): string | null {
  return null;
}

export function ThreadHandoffFollower(_input: { readonly shell: Pick<EnvironmentThreadShell, "environmentId" | "id" | "handoff"> | null | undefined }) {
  return null;
}

export function useThreadHandoffBannerItem(_shell: Pick<EnvironmentThreadShell, "environmentId" | "id" | "handoff"> | null | undefined): ComposerBannerStackItem | null {
  return null;
}
