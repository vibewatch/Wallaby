#!/usr/bin/env node
/**
 * Puts the on-device voice model into public/tts/ so Wallaby serves it itself:
 * Paradee-8M v1.3 int8 (Apache-2.0), pinned to one Hugging Face revision and
 * checked by SHA-256. The bundler emits ONNX Runtime's WASM binary as a static
 * asset, so browsers never contact a third party to read aloud.
 *
 * Files that are already present with the right hash are left alone. A failed
 * download warns and exits 0 so a build without network still succeeds; the
 * reader then offers only the browser's own voices. Set
 * WALLABY_TTS_ASSETS=required to make it fatal, or =skip to do nothing.
 * WALLABY_TTS_MODEL_BASE_URL points at a mirror holding the same files.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.join(import.meta.dirname, "..", "public", "tts");
const mode = process.env.WALLABY_TTS_ASSETS?.trim().toLowerCase() || "optional";

const REVISION = "b569f5efb789af5ba643a44af348427242ceb784";
const MODEL_BASE = process.env.WALLABY_TTS_MODEL_BASE_URL?.trim().replace(/\/$/, "")
  || `https://huggingface.co/sahilmahendrakar/Paradee-8M-v1.3/resolve/${REVISION}`;

const MODEL_FILES = [
  { source: "config.json", target: "paradee-8m-v1.3/config.json", sha256: "021428dbdf35d2cc1d25f66e012ca2fef0439326eb3d60bea79955e223fdd713" },
  { source: "onnx/paradee_int8.onnx", target: "paradee-8m-v1.3/paradee_int8.onnx", sha256: "f68ed87562d040693dd0dd34e99c11b35ca24294e2149b840503bd1f25a2199f" },
  { source: "LICENSE", target: "paradee-8m-v1.3/LICENSE", sha256: "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30" },
];

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function hashOf(file) {
  try {
    return sha256(await readFile(file));
  } catch {
    return null;
  }
}

async function writeAtomically(file, bytes) {
  await mkdir(path.dirname(file), { recursive: true });
  const partial = `${file}.partial`;
  await writeFile(partial, bytes);
  await rename(partial, file);
}

async function fetchModelFile({ source, target, sha256: expected }) {
  const file = path.join(root, target);
  if ((await hashOf(file)) === expected) return false;
  const response = await fetch(`${MODEL_BASE}/${source}`, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${source}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`${source}: SHA-256 ${actual} does not match the pinned ${expected}`);
  await writeAtomically(file, bytes);
  return true;
}

async function main() {
  if (mode === "skip") return;
  const changed = [];
  try {
    for (const entry of MODEL_FILES) if (await fetchModelFile(entry)) changed.push(entry.target);
  } catch (error) {
    const message = `On-device voice model unavailable: ${error instanceof Error ? error.message : error}`;
    if (mode === "required") throw new Error(message);
    console.warn(JSON.stringify({ level: "warn", event: "tts.assets.unavailable", message }));
    return;
  }
  if (changed.length) console.log(`On-device voice assets updated: ${changed.join(", ")}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
