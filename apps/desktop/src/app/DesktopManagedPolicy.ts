import type { ManagedPolicyDocument } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class DesktopManagedPolicy extends Context.Service<
  DesktopManagedPolicy,
  {
    readonly read: Effect.Effect<
      { readonly source: string; readonly document: ManagedPolicyDocument } | undefined
    >;
  }
>()("@t3tools/desktop/app/DesktopManagedPolicy") {}

export const layer = Layer.succeed(
  DesktopManagedPolicy,
  DesktopManagedPolicy.of({ read: Effect.succeed(undefined) }),
);

export const layerTest = (policy?: ManagedPolicyDocument) =>
  Layer.succeed(
    DesktopManagedPolicy,
    DesktopManagedPolicy.of({
      read:
        policy === undefined
          ? Effect.succeed(undefined)
          : Effect.succeed({ source: "/test/policy.json", document: policy }),
    }),
  );
