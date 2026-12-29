import type { DeviceHostSummary, SshDeviceHostConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DeviceHost from "./DeviceHost.ts";

export class SshWindowsHostError extends Schema.TaggedError<SshWindowsHostError>()(
  "SshWindowsHostError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "SSH device hosts are disabled in offline mode.";
  }
}
export const isSshWindowsHostError = Schema.is(SshWindowsHostError);

export class SshConnectError extends Schema.TaggedError<SshConnectError>()("SshConnectError", {
  reason: Schema.Literals(["host_key_unknown", "host_key_changed", "auth", "resolve", "connect"]),
  target: Schema.String,
  detail: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `SSH device hosts are disabled in offline mode (${this.target}).`;
  }
}
export const isSshConnectError = Schema.is(SshConnectError);

export const probe = (
  config: SshDeviceHostConfig,
  _owner?: string,
): Effect.Effect<DeviceHostSummary, DeviceHost.DeviceHostError | SshWindowsHostError | SshConnectError> =>
  Effect.fail(
    new DeviceHost.DeviceHostError({
      hostId: config.id,
      step: "offline",
      cause: new Error("SSH device hosts are disabled in offline mode."),
    }),
  );

export const make = (
  config: SshDeviceHostConfig,
  _onReady?: (ready: DeviceHost.DeviceHostAgentReady) => Effect.Effect<void, DeviceHost.DeviceHostError>,
  _onStatus?: (status: "starting" | "ready" | "failed", detail?: string) => Effect.Effect<void>,
): Effect.Effect<DeviceHost.DeviceHostHandle, DeviceHost.DeviceHostError | SshWindowsHostError | SshConnectError> =>
  Effect.fail(
    new DeviceHost.DeviceHostError({
      hostId: config.id,
      step: "offline",
      cause: new Error("SSH device hosts are disabled in offline mode."),
    }),
  );
