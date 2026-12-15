/**
 * The on-device speech models and where their files come from. Paradee-8M (English) ships with
 * every client. Kokoro-82M v1.1-zh (Chinese, Apache-2.0) is 127 MB, so no client bundles it: the
 * server fetches each file once from a pinned Hugging Face revision, checks its SHA-256, keeps it,
 * and serves it to devices (`/api/speech-models/<model>/<file>`), which check the same SHA-256.
 * This file is the one place the URLs, sizes, and hashes are written down.
 */

export const PARADEE_MODEL = "paradee-8m-v1.3";
export const KOKORO_ZH_MODEL = "kokoro-82m-v1.1-zh-int8";

export type SpeechLanguage = "en" | "zh";

/** Which model speaks an entry's language; null when none does. Unknown languages are read as English. */
export function speechLanguageOf(language: string | null | undefined): SpeechLanguage | null {
  const tag = language?.trim().toLowerCase() ?? "";
  if (!tag || tag.startsWith("en")) return "en";
  if (tag === "zh" || tag.startsWith("zh-") || tag.startsWith("zh_") || tag === "cmn" || tag.startsWith("cmn-")) return "zh";
  return null;
}

export interface SpeechModelFile {
  /** Path under the model, as served at `/api/speech-models/<model>/<name>`. */
  name: string;
  /** Where the server fetches it from. */
  source: string;
  sha256: string;
  bytes: number;
}

const KOKORO_ZH_REPOSITORY = "onnx-community/Kokoro-82M-v1.1-zh-ONNX";
const KOKORO_ZH_REVISION = "6cc0f0d2ebe369a68b0df87c2b65c1af8c0ac3e3";

function huggingFace(path: string): string {
  return `https://huggingface.co/${KOKORO_ZH_REPOSITORY}/resolve/${KOKORO_ZH_REVISION}/${path}`;
}

const KOKORO_VOICE_BYTES = 510 * 256 * 4;

/**
 * Kokoro v1.1-zh's Chinese voices, in the order of the plan's voice `index`. Each `.bin` is a
 * float32 [510, 1, 256] table of style vectors; a run of n tokens uses row n.
 */
export const KOKORO_ZH_VOICES = [
  { id: "zf_001", sha256: "0a89ec12bb93fb9c74077924daf02568baad64e1f869389f5aaee01a386035f8" },
  { id: "zf_002", sha256: "452f96e1e3c20b14b228b5336a8d7e833b105f837d98ef53b4ddfce18eed39bf" },
  { id: "zf_003", sha256: "a70654663d013a700f8afe42d57d1ce03ff49af8bdedbbb56c7e3da6e820b788" },
  { id: "zm_009", sha256: "7b74d6ed22f201e2fa28758e78ce6197082779f2b80e69ea1bf877908609514a" },
  { id: "zm_010", sha256: "73b088f7e0dc47adca4d6a642ee68843df90ff56ec2800c29d96609989d6de0a" },
  { id: "zm_011", sha256: "ec4d7d934b9aa47e0e98e6ec802bb7b0a221be6f1b67d923d33b7082d9bbfe9f" },
] as const;

export type KokoroZhVoiceId = (typeof KOKORO_ZH_VOICES)[number]["id"];
export const DEFAULT_KOKORO_ZH_VOICE: KokoroZhVoiceId = "zf_001";

/** Every file of a downloadable model by its served name. */
export const SPEECH_MODEL_FILES: Readonly<Record<string, Readonly<Record<string, SpeechModelFile>>>> = {
  [KOKORO_ZH_MODEL]: Object.fromEntries([
    {
      name: "model.onnx",
      source: huggingFace("onnx/model_int8.onnx"),
      sha256: "58b9b997faeaf42b427bac24c8a6246b236b0561311f6b118318cd9d2f47acb1",
      bytes: 127_356_504,
    },
    {
      // The browser runs ONNX Runtime's WASM build on one thread, where int8's dynamically quantized
      // matrix products are about seven times slower than float32 (measured: 36 s against 4.9 s for
      // 2 s of speech), so browsers fetch the float32 graph instead.
      name: "model-fp32.onnx",
      source: huggingFace("onnx/model.onnx"),
      sha256: "94b973941b1852754f979be5d5e20be666d5c81d9bb886b88ae1dc85c9b895ca",
      bytes: 339_369_442,
    },
    ...KOKORO_ZH_VOICES.map((voice) => ({
      name: `voices/${voice.id}.bin`,
      source: huggingFace(`voices/${voice.id}.bin`),
      sha256: voice.sha256,
      bytes: KOKORO_VOICE_BYTES,
    })),
  ].map((file) => [file.name, file])),
};

/** A file as a client sees it: a path on this server and the hash to check it against. */
export interface SpeechModelDownload {
  url: string;
  sha256: string;
  bytes: number;
}

/** The file [name] of [model] in [files]; own properties only, so `constructor` and the like name nothing. */
export function speechModelFile(model: string, name: string, files: typeof SPEECH_MODEL_FILES = SPEECH_MODEL_FILES): SpeechModelFile | undefined {
  const modelFiles = Object.hasOwn(files, model) ? files[model] : undefined;
  return modelFiles && Object.hasOwn(modelFiles, name) ? modelFiles[name] : undefined;
}

function speechModelDownload(model: string, name: string): SpeechModelDownload | null {
  const file = speechModelFile(model, name);
  return file ? { url: `/api/speech-models/${model}/${file.name}`, sha256: file.sha256, bytes: file.bytes } : null;
}

/**
 * The model file and one voice's style table, for a plan response; `browserModel` is the same
 * network in float32 for browsers (same inputs, outputs, and tokens).
 */
export function kokoroZhDownload(voiceId: string): { model: SpeechModelDownload; voice: SpeechModelDownload; browserModel: SpeechModelDownload } {
  return {
    model: speechModelDownload(KOKORO_ZH_MODEL, "model.onnx")!,
    voice: speechModelDownload(KOKORO_ZH_MODEL, `voices/${voiceId}.bin`)!,
    browserModel: speechModelDownload(KOKORO_ZH_MODEL, "model-fp32.onnx")!,
  };
}
