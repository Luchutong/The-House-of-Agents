import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/** Error returned by capabilities that require a network or managed service. */
export class OfflineDisabled extends Error {
  readonly _tag = "OfflineDisabled" as const;
  constructor(capability: string) {
    super(`${capability} is disabled in offline mode.`);
  }
}

const disabled = (capability: string) => Effect.fail(new OfflineDisabled(capability));

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    readonly record: (...args: ReadonlyArray<unknown>) => Effect.Effect<boolean>;
    readonly recordOwners: (...args: ReadonlyArray<unknown>) => Effect.Effect<void>;
    readonly flush: Effect.Effect<void>;
  }
>()("t3/offline/AnalyticsService") {}

export const analyticsLayer = Layer.succeed(
  AnalyticsService,
  AnalyticsService.of({
    record: () => Effect.succeed(false),
    recordOwners: () => Effect.void,
    flush: Effect.void,
  }),
);

export class FeedbackStore extends Context.Service<
  FeedbackStore,
  Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>
>()("t3/offline/FeedbackStore") {}

export const feedbackLayer = Layer.succeed(
  FeedbackStore,
  FeedbackStore.of(
    new Proxy(
      {},
      {
        get: () => (..._args: ReadonlyArray<unknown>) => Effect.succeed(undefined),
      },
    ) as Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>,
  ),
);

export class GuestShareService extends Context.Service<
  GuestShareService,
  Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>
>()("t3/offline/GuestShareService") {}

export const guestShareLayer = Layer.succeed(
  GuestShareService,
  GuestShareService.of(
    new Proxy(
      {},
      {
        get: () => (..._args: ReadonlyArray<unknown>) => disabled("Guest sharing"),
      },
    ) as Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>,
  ),
);

export class PeerLinks extends Context.Service<
  PeerLinks,
  Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>
>()("t3/offline/PeerLinks") {}

export const peerLinksLayer = Layer.succeed(
  PeerLinks,
  PeerLinks.of(
    new Proxy(
      {},
      {
        get: (_target, key) =>
          key === "statusOf"
            ? () => Effect.succeed(undefined)
            : (..._args: ReadonlyArray<unknown>) => disabled("Peer linking"),
      },
    ) as Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>,
  ),
);

export class PeerMcpClient extends Context.Service<
  PeerMcpClient,
  Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>
>()("t3/offline/PeerMcpClient") {}

export const peerMcpClientLayer = Layer.succeed(
  PeerMcpClient,
  PeerMcpClient.of(
    new Proxy(
      {},
      {
        get: () => (..._args: ReadonlyArray<unknown>) => disabled("Peer delegation"),
      },
    ) as Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>,
  ),
);

export class PullRequestService extends Context.Service<
  PullRequestService,
  Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>
>()("t3/offline/PullRequestService") {}

export const pullRequestLayer = Layer.succeed(
  PullRequestService,
  PullRequestService.of(
    new Proxy(
      {},
      {
        get: (_target, key) =>
          key === "subscribeRefreshes" ||
          key === "subscribeRefreshEvents" ||
          key === "subscribeLinkedThreadRefreshes"
            ? Stream.empty
            : (..._args: ReadonlyArray<unknown>) => disabled("Pull request integration"),
      },
    ) as Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>,
  ),
);

export class IssueService extends Context.Service<
  IssueService,
  Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>
>()("t3/offline/IssueService") {}

export const issueLayer = Layer.succeed(
  IssueService,
  IssueService.of(
    new Proxy(
      {},
      {
        get: () => (..._args: ReadonlyArray<unknown>) => disabled("Issue tracker integration"),
      },
    ) as Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>,
  ),
);

export class DeviceService extends Context.Service<
  DeviceService,
  Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>
>()("t3/offline/DeviceService") {}

export const deviceLayer = Layer.succeed(
  DeviceService,
  DeviceService.of(
    new Proxy(
      {},
      {
        get: () => (..._args: ReadonlyArray<unknown>) => disabled("Device integration"),
      },
    ) as Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>,
  ),
);

export class SpeechService extends Context.Service<
  SpeechService,
  Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>
>()("t3/offline/SpeechService") {}

export const speechLayer = Layer.succeed(
  SpeechService,
  SpeechService.of(
    new Proxy(
      {},
      {
        get: () => (..._args: ReadonlyArray<unknown>) => disabled("Speech integration"),
      },
    ) as Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>,
  ),
);

export class CloudLink extends Context.Service<
  CloudLink,
  Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>
>()("t3/offline/CloudLink") {}

export const cloudLinkLayer = Layer.succeed(
  CloudLink,
  CloudLink.of(
    new Proxy(
      {},
      {
        get: () => (..._args: ReadonlyArray<unknown>) => disabled("Cloud linking"),
      },
    ) as Record<string, (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>>,
  ),
);
