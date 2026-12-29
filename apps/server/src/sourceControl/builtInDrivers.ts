import type { SourceControlProviderKind } from "@t3tools/contracts";
import type { SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSourceControlHost from "./ServerSourceControlHost.ts";

export class SourceControlDrivers extends Context.Service<SourceControlDrivers, {
  readonly kinds: ReadonlyArray<SourceControlProviderKind>;
  readonly get: (kind: SourceControlProviderKind) => Effect.Effect<SourceControlDriverInstance | null>;
  readonly loaded: () => ReadonlyArray<SourceControlDriverInstance>;
}>()("t3/sourceControl/builtInDrivers/SourceControlDrivers") {}

export function fromInstances(instances: ReadonlyArray<SourceControlDriverInstance>): SourceControlDrivers["Service"] {
  const byKind = new Map(instances.map((instance) => [instance.sourceControl.kind, instance]));
  return {
    kinds: [...byKind.keys()],
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
    loaded: () => instances,
  };
}

export const DriverLoaders = Context.Reference<Readonly<Record<string, never>>>(
  "t3/sourceControl/builtInDrivers/DriverLoaders",
  { defaultValue: () => ({}) },
);
export const make = Effect.succeed(fromInstances([]));
export const layer = Layer.succeed(SourceControlDrivers, fromInstances([])).pipe(
  Layer.provideMerge(ServerSourceControlHost.layer),
  Layer.provideMerge(SourceControlRateLimit.layer),
);
