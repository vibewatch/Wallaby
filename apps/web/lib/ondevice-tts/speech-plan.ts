/**
 * Speech plans: everything a device needs to speak text with Paradee-8M except the model run
 * itself. The Android app runs the model with ONNX Runtime but has no eSpeak-NG, so the
 * server phonemizes for it, the same way the browser does (`paradee-phonemes.ts`), and aligns
 * each word to the tokens it is spoken in (`alignWordsToTokens`). The device feeds `inputs` to
 * the model, then times each word from the duration frames the model returns
 * (`timeAlignedWords`). No audio is made here and nothing is sent elsewhere.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { filterToVocab, phonemizeParadeeEnglish, splitPhonemeStringIntoRuns } from "./paradee-phonemes";
import { DEFAULT_PARADEE_VOICE, isParadeeEnglishVoice, PARADEE_ENGLISH_VOICES } from "./voices";
import { alignWordsToTokens, MAX_SPEECH_CHUNK_CHARS, segmentTextIntoWords, splitTextWithOffsets } from "./word-timestamps";

export interface ParadeeConfig {
  sample_rate?: number;
  voices: string[];
  vocab: Record<string, number>;
}

/**
 * One spoken word: its UTF-16 offsets in the paragraph, the first and last token it is spoken
 * in (-1 when unvoiced), and the punctuation token that times an unvoiced word (-1 for none).
 */
export type PlannedWord = [start: number, end: number, first: number, last: number, punct: number];

export interface PlannedChunk {
  /** UTF-16 offsets of the chunk in its paragraph. */
  start: number;
  end: number;
  /** One `input_ids` row per model call, boundary tokens included. Token indices count across them. */
  inputs: number[][];
  /**
   * False when the words could not be matched to tokens; the device then times them in
   * proportion to their length across the chunk.
   */
  aligned: boolean;
  words: PlannedWord[];
  /** Token indices of the first and last phoneme. */
  edges: [number, number];
}

export interface PlannedParagraph {
  index: number;
  text: string;
  chunks: PlannedChunk[];
}

export interface SpeechPlanVoice {
  id: string;
  /** The model's `voice` input. */
  index: number;
}

let configPromise: Promise<ParadeeConfig> | null = null;

/** Reads the model's config.json (voices and phoneme vocabulary) once. */
export function loadParadeeConfig(directory: string): Promise<ParadeeConfig> {
  configPromise ??= readFile(path.join(directory, "config.json"), "utf8")
    .then((text) => JSON.parse(text) as ParadeeConfig)
    .catch((error: unknown) => {
      configPromise = null;
      throw error;
    });
  return configPromise;
}

export function planVoice(config: ParadeeConfig, voice: string | null | undefined): SpeechPlanVoice {
  const id = voice && isParadeeEnglishVoice(voice) ? voice : DEFAULT_PARADEE_VOICE;
  return { id, index: Math.max(0, config.voices.indexOf(id)) };
}

export const planVoices = PARADEE_ENGLISH_VOICES;

/** Plans one chunk of text: phonemize, split into model calls, align words to tokens. */
async function planChunk(text: string, start: number, config: ParadeeConfig, british: boolean): Promise<PlannedChunk> {
  const phonemes = await phonemizeParadeeEnglish(text, british);
  const runs = splitPhonemeStringIntoRuns(filterToVocab(phonemes, config.vocab));
  const inputs: number[][] = [];
  const tokens: string[] = [];
  for (const run of runs) {
    const chars = Array.from(run);
    inputs.push([0, ...chars.map((ch) => config.vocab[ch] ?? 0), 0]);
    tokens.push("$", ...chars, "$");
  }

  const end = start + text.length;
  const alignment = tokens.length >= 2 ? alignWordsToTokens(text, tokens) : null;
  if (!alignment) {
    const words = segmentTextIntoWords(text).segments
      .filter((segment) => segment.type === "word")
      .map((segment): PlannedWord => [start + segment.charStart, start + segment.charEnd, -1, -1, -1]);
    return { start, end, inputs, aligned: false, words, edges: [0, Math.max(0, tokens.length - 1)] };
  }
  const words = alignment.words.map((segment, w): PlannedWord => [
    start + segment.charStart,
    start + segment.charEnd,
    alignment.first[w]!,
    alignment.last[w]!,
    alignment.punct[w]!,
  ]);
  return { start, end, inputs, aligned: true, words, edges: alignment.edges };
}

/** Plans a paragraph in the same sentence-sized chunks the browser speaks. */
export async function planParagraph(index: number, text: string, config: ParadeeConfig, voice: SpeechPlanVoice): Promise<PlannedParagraph> {
  const british = voice.id.startsWith("b");
  const chunks: PlannedChunk[] = [];
  // eSpeak-NG keeps global WASM state, so chunks are phonemized one at a time.
  for (const span of splitTextWithOffsets(text, MAX_SPEECH_CHUNK_CHARS)) {
    chunks.push(await planChunk(span.text, span.charStart, config, british));
  }
  return { index, text, chunks };
}
