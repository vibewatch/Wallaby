/**
 * The server's copy of the downloadable speech models (`speech-models.ts`). A file is fetched from
 * its pinned source the first time a device asks for it, written to its own empty directory while
 * its SHA-256 is computed, and only moved into place when the hash matches. An operator can also
 * put the files there by hand (for a server without access to Hugging Face); they are checked
 * against the same hash before the first time they are served.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import { SPEECH_MODEL_FILES, speechModelFile, type SpeechModelFile } from "./speech-models";

/** Where downloaded models live: `WALLABY_SPEECH_MODEL_DIR`, else `storage/speech-models`. */
function speechModelDirectory(): string {
  return path.resolve(/* turbopackIgnore: true */ process.env.WALLABY_SPEECH_MODEL_DIR?.trim() || path.resolve(process.cwd(), "storage", "speech-models"));
}

/** `WALLABY_SPEECH_MODEL_MIRROR` replaces `https://huggingface.co` (for example with a mirror reachable from mainland China). */
function sourceUrl(file: SpeechModelFile): string {
  const mirror = process.env.WALLABY_SPEECH_MODEL_MIRROR?.trim().replace(/\/+$/, "");
  return mirror ? file.source.replace(/^https:\/\/huggingface\.co/, mirror) : file.source;
}

async function hashFile(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(filePath), hash);
  return hash.digest("hex");
}

/** Files already checked in this process, by path. */
const verified = new Set<string>();
const pending = new Map<string, Promise<string>>();

async function download(file: SpeechModelFile, target: string, fetcher: typeof fetch): Promise<void> {
  const scratch = path.join(speechModelDirectory(), ".partial", randomUUID());
  await mkdir(scratch, { recursive: true });
  try {
    const partial = path.join(scratch, path.basename(target));
    const response = await fetcher(sourceUrl(file), { redirect: "follow", signal: AbortSignal.timeout(15 * 60_000) });
    if (!response.ok || !response.body) throw new Error(`Speech model download failed with HTTP ${response.status}`);
    const hash = createHash("sha256");
    let bytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > file.bytes) return callback(new Error("Speech model download is larger than expected"));
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), counter, createWriteStream(partial));
    const digest = hash.digest("hex");
    if (bytes !== file.bytes || digest !== file.sha256) throw new Error(`Speech model ${file.name} failed its SHA-256 check`);
    await mkdir(path.dirname(target), { recursive: true });
    await rename(partial, target);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * The path of a model file on this server, fetched and checked first if needed; null for a file
 * no model has. Concurrent requests for the same file share one download.
 */
export async function speechModelPath(
  model: string,
  name: string,
  { fetcher = fetch, files = SPEECH_MODEL_FILES }: { fetcher?: typeof fetch; files?: typeof SPEECH_MODEL_FILES } = {},
): Promise<{ path: string; file: SpeechModelFile } | null> {
  const file = speechModelFile(model, name, files);
  if (!file) return null;
  const target = path.join(speechModelDirectory(), model, ...file.name.split("/"));
  if (verified.has(target)) return { path: target, file };
  let job = pending.get(target);
  if (!job) {
    job = (async () => {
      const existing = await stat(target).catch(() => null);
      if (existing && existing.size === file.bytes && (await hashFile(target)) === file.sha256) return target;
      // A wrong or partial copy is replaced.
      if (existing) await rm(target, { force: true });
      await download(file, target, fetcher);
      return target;
    })().finally(() => pending.delete(target));
    pending.set(target, job);
  }
  await job;
  verified.add(target);
  return { path: target, file };
}

/** For tests: forget which files were checked. */
export function forgetVerifiedSpeechModels(): void {
  verified.clear();
}

export function speechModelStream(filePath: string): ReadableStream<Uint8Array> {
  return Readable.toWeb(createReadStream(filePath)) as ReadableStream<Uint8Array>;
}
