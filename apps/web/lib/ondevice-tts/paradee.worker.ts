/**
 * Dedicated worker that runs Paradee-8M synthesis off the main thread.
 *
 * The model loads once per worker (on WASM) and stays warm across articles. Each `synthesize` request
 * streams sentence-sized chunks back with their samples and word timings; a
 * newer request or `cancel` supersedes the running one.
 */
import { ParadeeTTS } from "./paradee";
import { buildChunkAlignment, splitTextWithOffsets } from "./word-timestamps";
import type {
  ModelLoadProgress,
  OnDeviceWorkerRequest,
  OnDeviceWorkerResponse,
  SynthesizeRequest,
} from "./types";

/** Sentence chunk ceiling; keeps each model call well under 510 phonemes. */
const MAX_CHUNK_CHARS = 200;

type WorkerScope = {
  postMessage(message: OnDeviceWorkerResponse, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<OnDeviceWorkerRequest>) => void): void;
};

const scope = self as unknown as WorkerScope;

let ttsPromise: Promise<ParadeeTTS> | null = null;
let activeRequestId = 0;

function loadTts(requestId: number): Promise<ParadeeTTS> {
  if (!ttsPromise) {
    const fileProgress = new Map<string, { loaded: number; total: number }>();
    const onProgress = (info: ModelLoadProgress) => {
      if (!info.file || !info.total) return;
      fileProgress.set(info.file, { loaded: info.loaded ?? 0, total: info.total });
      let loaded = 0;
      let total = 0;
      for (const entry of fileProgress.values()) {
        loaded += entry.loaded;
        total += entry.total;
      }
      scope.postMessage({ type: "loading", requestId, progress: total > 0 ? (loaded / total) * 100 : 0 });
    };
    // Wallaby ships the WASM-only ONNX Runtime build (half the size of the
    // WebGPU one); an 8M-parameter model runs comfortably on the CPU.
    ttsPromise = ParadeeTTS.load({ device: "wasm", progressCallback: onProgress })
      .catch((err: unknown) => {
        ttsPromise = null;
        throw err;
      });
  }
  return ttsPromise;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

async function synthesize(request: SynthesizeRequest): Promise<void> {
  const { requestId, text, voice, speed } = request;
  const isCurrent = () => requestId === activeRequestId;

  let tts: ParadeeTTS;
  try {
    tts = await loadTts(requestId);
  } catch (err) {
    if (isCurrent()) {
      scope.postMessage({ type: "error", requestId, phase: "load", error: errorMessage(err, "Model load failed") });
    }
    return;
  }
  if (!isCurrent()) return;
  scope.postMessage({ type: "ready", requestId, device: tts.device });

  const spans = splitTextWithOffsets(text, MAX_CHUNK_CHARS);
  scope.postMessage({ type: "chunk_count", requestId, count: spans.length });

  let totalSamples = 0;
  let nextWordIndex = 0;
  try {
    for (let chunkIndex = 0; chunkIndex < spans.length; chunkIndex++) {
      if (!isCurrent()) return;
      const span = spans[chunkIndex]!;
      const generated = await tts.generate(span.text, { voice, speed });
      if (!isCurrent()) return;

      const alignment = buildChunkAlignment({
        chunkIndex,
        span,
        tokens: generated.tokens,
        durations: generated.durations,
        chunkSamples: generated.samples.length,
        totalSamplesBeforeChunk: totalSamples,
        sampleRate: generated.sampleRate,
        startingWordIndex: nextWordIndex,
      });
      totalSamples += generated.samples.length;
      nextWordIndex += alignment.words.length;

      scope.postMessage(
        {
          type: "chunk",
          requestId,
          samples: generated.samples,
          sampleRate: generated.sampleRate,
          words: alignment.words,
        },
        [generated.samples.buffer],
      );
    }
    if (isCurrent()) scope.postMessage({ type: "complete", requestId });
  } catch (err) {
    if (isCurrent()) {
      scope.postMessage({ type: "error", requestId, phase: "generate", error: errorMessage(err, "Synthesis failed") });
    }
  }
}

scope.addEventListener("message", (event) => {
  const message = event.data;
  if (!message) return;
  if (message.type === "cancel") {
    // Stop the running request; cancels for older, already-superseded
    // requests change nothing. Request ids start at 1, so 0 means idle.
    if (message.requestId === activeRequestId) activeRequestId = 0;
    return;
  }
  activeRequestId = message.requestId;
  void synthesize(message);
});
