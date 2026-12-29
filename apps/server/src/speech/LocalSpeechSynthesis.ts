import {
  SpeechSynthesisError,
  type SpeechSynthesisCatalog,
  type SpeechSynthesisModelInstall,
  type SpeechSynthesisPart,
  type SpeechSynthesisRequest,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { LocalAlignmentModel } from "./localSynthesisWorker.ts";

class LocalSynthesisUnknownModel extends Schema.TaggedError<LocalSynthesisUnknownModel>()(
  "LocalSynthesisUnknownModel",
  {},
) {}
class LocalSynthesisUnsupportedPlatform extends Schema.TaggedError<LocalSynthesisUnsupportedPlatform>()(
  "LocalSynthesisUnsupportedPlatform",
  {},
) {}
class LocalSynthesisBusy extends Schema.TaggedError<LocalSynthesisBusy>()(
  "LocalSynthesisBusy",
  {},
) {}
class LocalSynthesisModelNotFound extends Schema.TaggedError<LocalSynthesisModelNotFound>()(
  "LocalSynthesisModelNotFound",
  {},
) {}
class LocalSynthesisInstallFailed extends Schema.TaggedError<LocalSynthesisInstallFailed>()(
  "LocalSynthesisInstallFailed",
  { cause: Schema.Defect() },
) {}

export type LocalSynthesisInstallError =
  | LocalSynthesisUnknownModel
  | LocalSynthesisUnsupportedPlatform
  | LocalSynthesisBusy
  | LocalSynthesisModelNotFound
  | LocalSynthesisInstallFailed;

export class LocalSpeechSynthesis extends Context.Service<
  LocalSpeechSynthesis,
  {
    readonly catalog: Effect.Effect<SpeechSynthesisCatalog>;
    readonly download: (
      modelId: string,
    ) => Effect.Effect<SpeechSynthesisCatalog, LocalSynthesisInstallError>;
    readonly cancel: (modelId: string) => Effect.Effect<SpeechSynthesisCatalog>;
    readonly prepare: (modelId: string) => Effect.Effect<void>;
    readonly link: (
      source: string,
    ) => Effect.Effect<SpeechSynthesisCatalog, LocalSynthesisInstallError>;
    readonly remove: (
      modelId: string,
    ) => Effect.Effect<SpeechSynthesisCatalog, LocalSynthesisInstallError>;
    readonly stream: (
      request: SpeechSynthesisRequest,
    ) => Stream.Stream<SpeechSynthesisPart, SpeechSynthesisError>;
    readonly wordTiming: Effect.Effect<SpeechSynthesisModelInstall | undefined>;
    readonly align: (
      request: Parameters<LocalAlignmentModel["align"]>[0],
    ) => Effect.Effect<Awaited<ReturnType<LocalAlignmentModel["align"]>>, SpeechSynthesisError>;
  }
>()("t3/speech/LocalSpeechSynthesis") {}

export function localSynthesisLanguage(setting: string, languages: readonly string[]) {
  const wanted = setting.toLowerCase();
  const base = wanted.split("-")[0];
  return (
    languages.find((language) => language.toLowerCase() === wanted) ??
    languages.find((language) => language.toLowerCase() === base) ??
    languages.find((language) => language.toLowerCase().split("-")[0] === base)
  );
}

export function localSynthesisRuntime(_host: { readonly platform: string; readonly arch: string }) {
  return null;
}

const EMPTY_CATALOG: SpeechSynthesisCatalog = {
  supported: false,
  models: [],
};

export const layer = Layer.succeed(
  LocalSpeechSynthesis,
  LocalSpeechSynthesis.of({
    catalog: Effect.succeed(EMPTY_CATALOG),
    download: () => Effect.fail(new LocalSynthesisUnsupportedPlatform()),
    cancel: () => Effect.succeed(EMPTY_CATALOG),
    prepare: () => Effect.void,
    link: () => Effect.fail(new LocalSynthesisUnsupportedPlatform()),
    remove: () => Effect.succeed(EMPTY_CATALOG),
    stream: () =>
      Stream.fail(
        new SpeechSynthesisError({
          message: "Speech synthesis is disabled in offline mode.",
        }),
      ),
    wordTiming: Effect.succeed(undefined),
    align: () =>
      Effect.fail(
        new SpeechSynthesisError({
          message: "Speech alignment is disabled in offline mode.",
        }),
      ),
  }),
);
