import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { EnvironmentPresentation } from "../../state/environments";

export function savedBackendStatus(
  environment: EnvironmentPresentation,
  resolve: MessageResolver = mSource,
): {
  readonly text: string;
  readonly tone: "muted" | "error";
} {
  if (!environment.entry.enabled && environment.connection.phase !== "unsupported")
    return { text: resolve(msg({ context: "environment switched off" })`Off`), tone: "muted" };
  const { connection } = environment;
  const error = "error" in connection && typeof connection.error === "string" ? connection.error : null;
  switch (connection.phase) {
    case "connected":
      return { text: resolve(msg("Connected")), tone: "muted" };
    case "connecting":
      return { text: resolve(msg("Connecting")), tone: "muted" };
    case "reconnecting":
      if (connection.awaitingApproval) {
        return { text: error ?? resolve(msg("Waiting for approval")), tone: "muted" };
      }
      return {
        text: error ? resolve(msg`Reconnecting: ${{ error }}`) : resolve(msg("Reconnecting")),
        tone: "error",
      };
    case "unsupported":
      return { text: resolve(msg("Client not supported")), tone: "muted" };
    case "error":
      return {
        text: error
          ? resolve(msg`Connection failed: ${{ error }}`)
          : resolve(msg("Connection failed")),
        tone: "error",
      };
    case "offline":
      return { text: resolve(msg("Offline")), tone: "muted" };
    case "available":
      return { text: resolve(msg("Not connected")), tone: "muted" };
  }
}
