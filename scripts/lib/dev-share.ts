import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class TailscaleUnavailableError extends Schema.TaggedError<TailscaleUnavailableError>()(
  "TailscaleUnavailableError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Tailscale sharing is disabled in offline mode.";
  }
}

export class TailnetNameMissingError extends Schema.TaggedError<TailnetNameMissingError>()(
  "TailnetNameMissingError",
  {},
) {}

export class DevServeFailedError extends Schema.TaggedError<DevServeFailedError>()(
  "DevServeFailedError",
  { cause: Schema.Defect() },
) {}

export class DevServePortTakenError extends Schema.TaggedError<DevServePortTakenError>()(
  "DevServePortTakenError",
  { servePort: Schema.Number },
) {}

export type DevShareError =
  | TailscaleUnavailableError
  | TailnetNameMissingError
  | DevServeFailedError
  | DevServePortTakenError;

export interface DevShareResult {
  readonly url: string;
  readonly stop: Effect.Effect<void>;
}

export const unshareDevServer = (..._args: ReadonlyArray<unknown>): Effect.Effect<void> => Effect.void;

export const shareDevServer = (
  _input: unknown,
): Effect.Effect<DevShareResult, DevShareError> =>
  Effect.fail(new TailscaleUnavailableError({ cause: new Error("Disabled in offline mode") }));
