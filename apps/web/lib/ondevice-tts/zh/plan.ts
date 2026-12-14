/**
 * Speech plans for Kokoro v1.1-zh: the Chinese counterpart of `speech-plan.ts`. A paragraph is cut
 * into short clauses (so the first audio comes quickly), each clause is phonemized by the Chinese
 * front-end, and every character, number, and Latin word is mapped to the tokens it is spoken in.
 * The device feeds `inputs` to the model and times each character from the model's `duration`
 * output, exactly as it times English words.
 */
import { filterToVocab, phonemizeParadeeEnglish } from "../paradee-phonemes";
import type { PlannedChunk, PlannedParagraph, PlannedWord, SpeechPlanVoice } from "../speech-plan";
import { DEFAULT_KOKORO_ZH_VOICE, KOKORO_ZH_VOICES } from "../speech-models";
import { phonemizeChinese } from "./frontend";

/** Kokoro v1.1-zh's phoneme vocabulary (`tokenizer.json` of the pinned revision); `$` (0) pads each run. */
// prettier-ignore
export const KOKORO_ZH_VOCAB: Readonly<Record<string, number>> = {
  ";": 1, ":": 2, ",": 3, ".": 4, "!": 5, "?": 6, "/": 7, "—": 9, "…": 10, "\"": 11, "(": 12, ")": 13, "“": 14, "”": 15, " ": 16,
  "̃": 17, "ʣ": 18, "ʥ": 19, "ʦ": 20, "ʨ": 21, "ᵝ": 22, "ㄓ": 23, "A": 24, "I": 25, "ㄅ": 30, "O": 31, "ㄆ": 32, "Q": 33,
  "R": 34, "S": 35, "T": 36, "ㄇ": 37, "ㄈ": 38, "W": 39, "ㄉ": 40, "Y": 41, "ᵊ": 42, "a": 43, "b": 44, "c": 45, "d": 46,
  "e": 47, "f": 48, "ㄊ": 49, "h": 50, "i": 51, "j": 52, "k": 53, "l": 54, "m": 55, "n": 56, "o": 57, "p": 58, "q": 59,
  "r": 60, "s": 61, "t": 62, "u": 63, "v": 64, "w": 65, "x": 66, "y": 67, "z": 68, "ɑ": 69, "ɐ": 70, "ɒ": 71, "æ": 72,
  "ㄋ": 73, "ㄌ": 74, "β": 75, "ɔ": 76, "ɕ": 77, "ç": 78, "ㄍ": 79, "ɖ": 80, "ð": 81, "ʤ": 82, "ə": 83, "ㄎ": 84, "ㄦ": 85,
  "ɛ": 86, "ɜ": 87, "ㄏ": 88, "ㄐ": 89, "ɟ": 90, "ㄑ": 91, "ɡ": 92, "ㄒ": 93, "ㄔ": 94, "ㄕ": 95, "ㄗ": 96, "ㄘ": 97, "ㄙ": 98,
  "月": 99, "ㄚ": 100, "ɨ": 101, "ɪ": 102, "ʝ": 103, "ㄛ": 104, "ㄝ": 105, "ㄞ": 106, "ㄟ": 107, "ㄠ": 108, "ㄡ": 109, "ɯ": 110,
  "ɰ": 111, "ŋ": 112, "ɳ": 113, "ɲ": 114, "ɴ": 115, "ø": 116, "ㄢ": 117, "ɸ": 118, "θ": 119, "œ": 120, "ㄣ": 121, "ㄤ": 122,
  "ɹ": 123, "ㄥ": 124, "ɾ": 125, "ㄖ": 126, "ㄧ": 127, "ʁ": 128, "ɽ": 129, "ʂ": 130, "ʃ": 131, "ʈ": 132, "ʧ": 133, "ㄨ": 134,
  "ʊ": 135, "ʋ": 136, "ㄩ": 137, "ʌ": 138, "ɣ": 139, "ㄜ": 140, "ㄭ": 141, "χ": 142, "ʎ": 143, "十": 144, "压": 145, "言": 146,
  "ʒ": 147, "ʔ": 148, "阳": 149, "要": 150, "阴": 151, "应": 152, "用": 153, "又": 154, "中": 155, "ˈ": 156, "ˌ": 157, "ː": 158,
  "穵": 159, "外": 160, "万": 161, "ʰ": 162, "王": 163, "ʲ": 164, "为": 165, "文": 166, "瓮": 167, "我": 168, "3": 169, "5": 170,
  "1": 171, "2": 172, "4": 173, "元": 175, "云": 176, "ᵻ": 177,
};

export const KOKORO_SAMPLE_RATE = 24_000;
/** Tokens per model call, pads excluded. The model takes 512 positions; voice tables have 510 rows. */
export const KOKORO_MAX_TOKENS = 400;
/** Clauses longer than this are cut at commas, then anywhere, so each model call stays short. */
export const ZH_MAX_CHUNK_CHARS = 48;

const SENTENCE_END = /[。！？!?；;…]/;
const CLAUSE_END = /[，,、：:]/;
const CLOSERS = /[”’」』》）)\]"'\s]/;
const BREAKS = new Set(["/", " ", ",", ".", "!", "?", ";", ":", "—", "…"]);

export const kokoroZhVoices: SpeechPlanVoice[] = KOKORO_ZH_VOICES.map((voice, index) => ({ id: voice.id, index }));

export function planZhVoice(voice: string | null | undefined): SpeechPlanVoice {
  return kokoroZhVoices.find((candidate) => candidate.id === voice) ?? kokoroZhVoices.find((candidate) => candidate.id === DEFAULT_KOKORO_ZH_VOICE)!;
}

interface Span {
  start: number;
  end: number;
}

function cut(text: string, start: number, end: number, boundary: RegExp, limit: number, out: Span[]): void {
  let from = start;
  let lastBreak = -1;
  for (let i = start; i < end; i++) {
    const ch = text[i]!;
    // A period between digits or letters (3.14, e.g.) does not end anything.
    const isBreak = boundary.test(ch) && !(ch === "." && /\w/.test(text[i + 1] ?? ""));
    if (isBreak) {
      let j = i + 1;
      while (j < end && (boundary.test(text[j]!) || CLOSERS.test(text[j]!))) j++;
      lastBreak = j;
      i = j - 1;
      if (boundary === SENTENCE_END) {
        out.push({ start: from, end: j });
        from = j;
        lastBreak = -1;
        continue;
      }
    }
    if (boundary !== SENTENCE_END && i + 1 - from > limit) {
      const at = lastBreak > from ? lastBreak : i + 1;
      out.push({ start: from, end: at });
      from = at;
      lastBreak = -1;
    }
  }
  if (from < end) out.push({ start: from, end });
}

/** Sentences, then clauses of at most `limit` characters, as UTF-16 spans of `text` without outer spaces. */
export function splitChineseText(text: string, limit = ZH_MAX_CHUNK_CHARS): Span[] {
  const sentences: Span[] = [];
  cut(text, 0, text.length, SENTENCE_END, limit, sentences);
  const spans: Span[] = [];
  for (const sentence of sentences) {
    if (sentence.end - sentence.start <= limit) spans.push(sentence);
    else cut(text, sentence.start, sentence.end, CLAUSE_END, limit, spans);
  }
  return spans
    .map((span) => {
      let { start, end } = span;
      while (start < end && /\s/.test(text[start]!)) start++;
      while (end > start && /\s/.test(text[end - 1]!)) end--;
      return { start, end };
    })
    .filter((span) => span.end > span.start);
}

function englishPhonemes(word: string): Promise<string> {
  return phonemizeParadeeEnglish(word, false).then((phonemes) => filterToVocab(phonemes, KOKORO_ZH_VOCAB));
}

/** Plans one clause: phonemize, keep what the model has tokens for, split into model calls, map characters to tokens. */
async function planChunk(text: string, span: Span): Promise<PlannedChunk> {
  const { phonemes, words } = await phonemizeChinese(text.slice(span.start, span.end), englishPhonemes);
  const symbols = Array.from(phonemes);
  // Each symbol's position among the kept ones, or -1 when the model has no token for it.
  const kept: number[] = [];
  const ids: number[] = [];
  for (const symbol of symbols) {
    const id = KOKORO_ZH_VOCAB[symbol];
    kept.push(id === undefined ? -1 : ids.length);
    if (id !== undefined) ids.push(id);
  }
  // Model calls of at most KOKORO_MAX_TOKENS, cut after a word or pause symbol.
  const rows: [number, number][] = [];
  for (let from = 0; from < ids.length; ) {
    let to = Math.min(ids.length, from + KOKORO_MAX_TOKENS);
    if (to < ids.length) {
      let at = to;
      while (at > from + 1 && !BREAKS.has(symbols[kept.indexOf(at - 1)] ?? "")) at--;
      if (at > from + 1) to = at;
    }
    rows.push([from, to]);
    from = to;
  }
  const inputs = rows.map(([from, to]) => [0, ...ids.slice(from, to), 0]);
  // A kept symbol's token index across the rows, pads included.
  const tokenOf = (position: number): number => {
    let base = 0;
    for (const [from, to] of rows) {
      if (position < to) return base + 1 + position - from;
      base += to - from + 2;
    }
    return -1;
  };
  const firstKept = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (kept[i]! >= 0) return kept[i]!;
    return -1;
  };
  const lastKept = (from: number, to: number) => {
    for (let i = to - 1; i >= from; i--) if (kept[i]! >= 0) return kept[i]!;
    return -1;
  };

  const planned: PlannedWord[] = [];
  let aligned = false;
  for (const word of words) {
    if (word.punctuation) continue;
    const first = firstKept(word.first, word.last);
    const last = lastKept(word.first, word.last);
    if (first >= 0) aligned = true;
    // An unspoken character is timed by the pause symbol after it, if any.
    let punct = -1;
    if (first < 0) {
      const next = words.find((candidate) => candidate.punctuation && candidate.first >= word.last);
      if (next) punct = firstKept(next.first, next.last);
    }
    planned.push([
      span.start + word.start,
      span.start + word.end,
      first >= 0 ? tokenOf(first) : -1,
      last >= 0 ? tokenOf(last) : -1,
      punct >= 0 ? tokenOf(punct) : -1,
    ]);
  }
  const total = inputs.reduce((sum, row) => sum + row.length, 0);
  return { start: span.start, end: span.end, inputs, aligned, words: planned, edges: [ids.length ? 1 : 0, Math.max(0, total - 2)] };
}

/** Plans a Chinese paragraph in clause-sized chunks. */
export async function planChineseParagraph(index: number, text: string): Promise<PlannedParagraph> {
  const chunks: PlannedChunk[] = [];
  // English words go through eSpeak-NG, which keeps global state, so chunks are planned one at a time.
  for (const span of splitChineseText(text)) chunks.push(await planChunk(text, span));
  return { index, text, chunks: chunks.filter((chunk) => chunk.inputs.length > 0) };
}
