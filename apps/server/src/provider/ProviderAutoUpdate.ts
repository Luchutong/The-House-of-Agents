import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
export type SeenReleases = Map<string, { version: string; installAt: number; attempts: number }>;
export const sweep = (..._args: ReadonlyArray<unknown>) => Effect.void;
export const layer = Layer.empty;
