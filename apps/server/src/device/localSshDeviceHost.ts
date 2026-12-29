import type { DeviceHostConfig, SshDeviceHostConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

export const isLocalSshDeviceHost = (_host: SshDeviceHostConfig): Effect.Effect<boolean> =>
  Effect.succeed(false);

export const remoteSshDeviceHosts = <Host extends DeviceHostConfig>(
  hosts: ReadonlyArray<Host>,
): Effect.Effect<ReadonlyArray<Host>> => Effect.succeed(hosts.filter((host) => host.kind !== "ssh"));
