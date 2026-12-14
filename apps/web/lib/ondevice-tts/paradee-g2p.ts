/**
 * ONNX Runtime and model-file helpers for Paradee-8M in the browser. Ported from
 * huangyingting/neural-readalong (`src/lib/paradee-g2p.ts`, Apache-2.0); the English
 * phonemizer it used to hold is in `paradee-phonemes.ts` and re-exported here.
 *
 * Adapted for Wallaby from the ReadWise port. The model files are put into
 * `public/tts/` by `scripts/fetch-tts-assets.mjs`, and the bundler emits the
 * ONNX Runtime WASM binary as a hashed `/_next/static/media/` asset, so
 * Wallaby serves both itself and nothing loads from a third-party CDN.
 */
import * as ort from "onnxruntime-web/wasm";
import type { ModelLoadProgress } from "./types";

export { normalizeParadeeEnglishText, phonemizeParadeeEnglish, toMisaki } from "./paradee-phonemes";

export const ONDEVICE_TTS_ASSET_PATHS = {
  modelConfig: "/tts/paradee-8m-v1.3/config.json",
  model: "/tts/paradee-8m-v1.3/paradee_int8.onnx",
} as const;

/**
 * Cache Storage bucket for the public model files, kept apart from the
 * service worker's caches; the model holds no private data. Bump the version when the
 * hosted model files change.
 */
export const ONDEVICE_TTS_CACHE_NAME = "ondevice-tts-paradee-v1";

// ── ONNX Runtime helpers ───────────────────────────────────────────────────

let ortConfigured = false;

function ensureOrtWebConfigured(): void {
  if (ortConfigured || !ort.env?.wasm) return;
  ortConfigured = true;
  // wasmPaths stays unset: onnxruntime-web finds its .wasm through
  // `new URL(..., import.meta.url)`, which the bundler emits same-origin.
  // Pages are not cross-origin isolated, so threads are unavailable.
  ort.env.wasm.numThreads = 1;
  // Already inside a dedicated worker; no extra proxy worker needed.
  ort.env.wasm.proxy = false;
}

let sessionCreationChain: Promise<unknown> = Promise.resolve();
let sessionRunChain: Promise<unknown> = Promise.resolve();

export async function createSerializedOrtSession(
  modelBytes: Uint8Array,
  options: ort.InferenceSession.SessionOptions,
): Promise<ort.InferenceSession> {
  ensureOrtWebConfigured();
  const create = () => ort.InferenceSession.create(modelBytes, options);
  const next = sessionCreationChain.then(create, create);
  sessionCreationChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function runSerializedOrtSession(
  session: ort.InferenceSession,
  feeds: ort.InferenceSession.FeedsType,
): Promise<ort.InferenceSession.ReturnType> {
  const run = () => session.run(feeds);
  const next = sessionRunChain.then(run, run);
  sessionRunChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Fetches a same-origin model asset, caching it in Cache Storage so later
 * visits load the model without re-downloading.
 */
export async function fetchCachedBytes(
  url: string,
  options: {
    fileLabel?: string;
    progressCallback?: (info: ModelLoadProgress) => void;
  } = {},
): Promise<Uint8Array> {
  const { fileLabel = url.split("/").pop() ?? "model", progressCallback } = options;

  let cache: Cache | undefined;
  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(ONDEVICE_TTS_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        const buf = new Uint8Array(await cached.arrayBuffer());
        progressCallback?.({ file: fileLabel, loaded: buf.byteLength, total: buf.byteLength, progress: 100 });
        return buf;
      }
    } catch {
      cache = undefined;
    }
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${fileLabel} (HTTP ${response.status})`);
  }

  const totalBytes = Number(response.headers.get("content-length") ?? 0);
  let bytes: Uint8Array;
  if (response.body && totalBytes > 0 && progressCallback) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        loaded += value.byteLength;
        progressCallback({ file: fileLabel, loaded, total: totalBytes, progress: (loaded / totalBytes) * 100 });
      }
    }
    bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    bytes = new Uint8Array(await response.arrayBuffer());
    progressCallback?.({ file: fileLabel, loaded: bytes.byteLength, total: bytes.byteLength, progress: 100 });
  }

  if (cache) {
    try {
      await cache.put(
        url,
        new Response(bytes.slice().buffer, {
          headers: { "content-type": response.headers.get("content-type") ?? "application/octet-stream" },
        }),
      );
    } catch {
      // Cache Storage is best-effort (quota, private mode).
    }
  }
  return bytes;
}
