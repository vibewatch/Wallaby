/**
 * Dedicated worker that runs Kokoro v1.1-zh (the Chinese natural voice) in the browser. The model
 * and voice files come from this Wallaby instance (`/api/speech-models/…`), are checked against the
 * SHA-256 the plan names, and are kept in Cache Storage under that hash, so later visits skip the
 * 127 MB download. Each request speaks one planned chunk: one model call per `inputs` row.
 */
import * as ort from "onnxruntime-web/wasm";

export type KokoroFile = { url: string; sha256: string; bytes: number };

export type KokoroWorkerRequest = {
  type: "speak";
  requestId: number;
  model: KokoroFile;
  voice: KokoroFile;
  inputs: number[][];
  speed: number;
};

export type KokoroWorkerResponse =
  | { type: "loading"; requestId: number; progress: number }
  | { type: "spoken"; requestId: number; samples: Float32Array; durations: Float32Array }
  | { type: "error"; requestId: number; message: string };

type WorkerScope = {
  postMessage(message: KokoroWorkerResponse, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<KokoroWorkerRequest>) => void): void;
};

const scope = self as unknown as WorkerScope;
const CACHE = "ondevice-tts-kokoro-zh-v1";
const STYLE_SIZE = 256;
const STYLE_ROWS = 510;

let session: { sha256: string; promise: Promise<ort.InferenceSession> } | null = null;
const voices = new Map<string, Promise<Float32Array>>();
let chain: Promise<unknown> = Promise.resolve();

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The file's bytes, from Cache Storage by hash or downloaded, and only when the hash matches. */
async function fetchChecked(file: KokoroFile, onProgress: (loaded: number) => void): Promise<Uint8Array> {
  const key = `/kokoro/${file.sha256}`;
  let cache: Cache | undefined;
  try {
    cache = await caches.open(CACHE);
    const kept = await cache.match(key);
    if (kept) {
      const bytes = new Uint8Array(await kept.arrayBuffer());
      if (bytes.byteLength === file.bytes) return bytes;
    }
  } catch {
    cache = undefined;
  }
  const response = await fetch(file.url, { credentials: "same-origin" });
  if (!response.ok || !response.body) throw new Error(`Could not download the Chinese voice (HTTP ${response.status})`);
  const bytes = new Uint8Array(file.bytes);
  const reader = response.body.getReader();
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.byteLength > file.bytes) throw new Error("The Chinese voice download is larger than expected");
    bytes.set(value, loaded);
    loaded += value.byteLength;
    onProgress(loaded);
  }
  if (loaded !== file.bytes || hex(await crypto.subtle.digest("SHA-256", bytes)) !== file.sha256) {
    throw new Error("The Chinese voice download was damaged; try again");
  }
  await cache?.put(key, new Response(bytes, { headers: { "content-type": "application/octet-stream" } })).catch(() => undefined);
  return bytes;
}

function loadSession(request: KokoroWorkerRequest): Promise<ort.InferenceSession> {
  if (session?.sha256 !== request.model.sha256) {
    const total = request.model.bytes + request.voice.bytes;
    const promise = fetchChecked(request.model, (loaded) => {
      scope.postMessage({ type: "loading", requestId: request.requestId, progress: (loaded / total) * 100 });
    }).then((bytes) => {
      // Pages are not cross-origin isolated, so ONNX Runtime has one thread, inside this worker.
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      return ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    });
    promise.catch(() => { if (session?.promise === promise) session = null; });
    session = { sha256: request.model.sha256, promise };
  }
  return session.promise;
}

function loadVoice(file: KokoroFile): Promise<Float32Array> {
  let styles = voices.get(file.sha256);
  if (!styles) {
    styles = fetchChecked(file, () => undefined).then((bytes) => {
      if (bytes.byteLength !== STYLE_ROWS * STYLE_SIZE * 4) throw new Error("The Chinese voice file has the wrong size");
      return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    });
    styles.catch(() => voices.delete(file.sha256));
    voices.set(file.sha256, styles);
  }
  return styles;
}

async function speak(request: KokoroWorkerRequest): Promise<void> {
  const model = await loadSession(request);
  const styles = await loadVoice(request.voice);
  const parts: Float32Array[] = [];
  const frames: number[] = [];
  for (const row of request.inputs) {
    // The style for a call is the voice's row for its phoneme count (pads excluded).
    const index = Math.min(Math.max(row.length - 2, 0), STYLE_ROWS - 1);
    const feeds = {
      input_ids: new ort.Tensor("int64", BigInt64Array.from(row, (id) => BigInt(id)), [1, row.length]),
      style: new ort.Tensor("float32", styles.slice(index * STYLE_SIZE, (index + 1) * STYLE_SIZE), [1, STYLE_SIZE]),
      speed: new ort.Tensor("float32", new Float32Array([request.speed]), [1]),
    };
    const result = await model.run(feeds);
    parts.push(result.waveform!.data as Float32Array);
    for (const frame of result.duration!.data as BigInt64Array) frames.push(Number(frame));
  }
  const samples = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { samples.set(part, at); at += part.length; }
  const durations = Float32Array.from(frames);
  scope.postMessage({ type: "spoken", requestId: request.requestId, samples, durations }, [samples.buffer, durations.buffer]);
}

scope.addEventListener("message", (event) => {
  const request = event.data;
  if (request.type !== "speak") return;
  // One model call at a time; requests are answered in order.
  const run = () => speak(request).catch((error: unknown) => {
    scope.postMessage({ type: "error", requestId: request.requestId, message: error instanceof Error ? error.message : "The Chinese voice failed" });
  });
  chain = chain.then(run, run);
});
