import { ManagedPolicyDocument, type ManagedPolicySummary } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ManagedProviders from "./managedProviders.ts";
import * as ManagedSettings from "./managedSettings.ts";

export class ManagedPolicy extends Context.Service<ManagedPolicy, {
  readonly path: string;
  readonly document: ManagedPolicyDocument | undefined;
  readonly settings: ManagedSettings.ManagedSettings;
  readonly providers: ManagedProviders.ManagedProviders;
  readonly summary: ManagedPolicySummary | undefined;
}>()("t3/policy/ManagedPolicy") {}

export const deniedBy = (_policy: Pick<ManagedPolicy["Service"], "document">, _capability: string) => undefined;
export const loadedPolicy = (
  _policy: Pick<ManagedPolicy["Service"], "path" | "document">,
) => Effect.succeed(null);
export const fromDocument = Effect.fn("ManagedPolicy.fromDocument")((_path: string, _input: ManagedPolicyDocument | undefined) =>
  Effect.succeed(ManagedPolicy.of({
    path: _path,
    document: undefined,
    settings: ManagedSettings.unmanagedSettings,
    providers: ManagedProviders.unmanagedProviders,
    summary: undefined,
  })),
);
export const load = Effect.fn("ManagedPolicy.load")(() => fromDocument("offline", undefined));
export const layer = Layer.effect(ManagedPolicy, Effect.succeed(ManagedPolicy.of({
  path: "offline",
  document: undefined,
  settings: ManagedSettings.unmanagedSettings,
  providers: ManagedProviders.unmanagedProviders,
  summary: undefined,
})));
export const layerTest = layer;
