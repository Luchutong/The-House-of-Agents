import { IssueTrackerKind } from "@t3tools/contracts";
import type { IssueTrackerApi, StandaloneIssueTrackerApi } from "@t3tools/source-control-core/server/IssueTracker";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class IssueTrackerRegistry extends Context.Service<IssueTrackerRegistry, {
  readonly get: (kind: IssueTrackerKind) => Effect.Effect<IssueTrackerApi | null>;
  readonly standalone: Effect.Effect<ReadonlyArray<StandaloneIssueTrackerApi>>;
  readonly standaloneKinds: ReadonlyArray<IssueTrackerKind>;
}>()("t3/issue/IssueTrackerRegistry") {}

export const fromTrackers = (_trackers: ReadonlyArray<IssueTrackerApi>): IssueTrackerRegistry["Service"] => ({
  get: () => Effect.succeed(null),
  standalone: Effect.succeed([]),
  standaloneKinds: [],
});
export const layer = Layer.succeed(IssueTrackerRegistry, fromTrackers([]));
