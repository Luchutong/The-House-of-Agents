export type SpeechSpan = { readonly start: number; readonly end: number };

export interface LocalSynthesisRequest {
  readonly text: string;
  readonly voice?: string;
  readonly speed?: number;
  readonly language?: string;
}

export interface LocalSynthesisModel {
  readonly synthesize: (request: LocalSynthesisRequest) => Promise<never>;
  readonly dispose: () => Promise<void>;
}

export interface LocalAlignmentModel {
  readonly align: (input: {
    readonly audio: Uint8Array;
    readonly text: string;
    readonly language?: string;
  }) => Promise<ReadonlyArray<{ readonly word: string; readonly start: number; readonly end: number }>>;
  readonly dispose: () => Promise<void>;
}

export async function runLocalSynthesisWorker(): Promise<void> {
  throw new Error("Local speech synthesis is disabled in offline mode.");
}

export async function loadLocalSynthesisModel(_options: unknown): Promise<LocalSynthesisModel> {
  throw new Error("Local speech synthesis is disabled in offline mode.");
}

export async function loadLocalAlignmentModel(_options: unknown): Promise<LocalAlignmentModel> {
  throw new Error("Local speech alignment is disabled in offline mode.");
}
