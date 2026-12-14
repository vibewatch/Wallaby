/**
 * English grapheme-to-phoneme conversion for Paradee-8M: eSpeak-NG (WASM) IPA converted to
 * the Misaki phoneme alphabet, and the phoneme runs one model call reads. Ported from
 * huangyingting/neural-readalong (`src/lib/phonemize.ts`, `src/lib/paradee-g2p.ts`,
 * Apache-2.0). Has no ONNX Runtime dependency, so the server uses it too: it prepares speech
 * for the Android app, which runs the model itself (`speech-plan.ts`).
 */
import { phonemize as espeakng } from "phonemizer";
import { normalizeText } from "./text-normalize";

/** Phonemes one model call accepts, between its two boundary tokens. */
export const PARADEE_MAX_PHONEMES = 510;

// ── eSpeak-NG IPA → Misaki phonemes ────────────────────────────────────────

const E2M_RULES: ReadonlyArray<readonly [string, string]> = [
  ["ʔˌn̩", "ʔn"],
  ["ʔn̩", "ʔn"],
  ["aɪ", "I"],
  ["aʊ", "W"],
  ["dʒ", "ʤ"],
  ["eɪ", "A"],
  ["e", "A"],
  ["tʃ", "ʧ"],
  ["ɔɪ", "Y"],
  ["ʲo", "jo"],
  ["ʲə", "jə"],
  ["ʲ", ""],
  ["ɚ", "əɹ"],
  ["r", "ɹ"],
  ["x", "k"],
  ["ç", "k"],
  ["ɬ", "l"],
  ["̃", ""],
];

/**
 * Converts eSpeak-NG English IPA into the Misaki/Kokoro phoneme alphabet
 * expected by Paradee-8M (`af_heart`, `am_puck`, `bf_isabella`, `bm_fable`).
 */
export function toMisaki(ps: string, british = false): string {
  let out = ps;
  if (british) {
    out = out.split("eə").join("ɛː");
  }
  for (const [src, dst] of E2M_RULES) {
    out = out.split(src).join(dst);
  }
  out = out.replace(/(\S)̩/gu, "ᵊ$1").replace(/̩/g, "");
  out = out.replace(/əl(?=[\s;:,.!?—…"“”()]|$)/gu, "ᵊl");
  out = british
    ? out.replace(/ɐ(?!n?(?:[\s;:,.!?—…"“”()]|$))/gu, "ə")
    : out.replace(/ɐ(?![\s;:,.!?—…"“”()]|$)/gu, "ə");
  if (british) {
    out = out.split("iə").join("ɪə").split("əʊ").join("Q");
    out = out.replace(/(^|\s)ðɪ(?=\s|$)/gu, "$1ði");
  } else {
    out = out
      .split("oʊ")
      .join("O")
      .split("ɜːɹ")
      .join("ɜɹ")
      .split("ɜː")
      .join("ɜɹ")
      .split("ɪə")
      .join("iə")
      .split("ː")
      .join("");
  }
  out = out.split("o").join("ɔ");
  return out.split("ɾ").join("T").split("ʔ").join("t");
}

export function normalizeParadeeEnglishText(text: string): string {
  return normalizeText(text).replace(/«/g, "(").replace(/»/g, ")");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const ENGLISH_PUNCTUATION = ';:,.!?¡¿—…"()“”{}[]';
const ENGLISH_PUNCTUATION_PATTERN = new RegExp(
  `(\\s*[${escapeRegExp(ENGLISH_PUNCTUATION)}]+\\s*)+`,
  "g",
);

function splitKeepingDelimiters(
  text: string,
  regex: RegExp,
): Array<{ match: boolean; text: string }> {
  const result: Array<{ match: boolean; text: string }> = [];
  let prev = 0;
  for (const match of text.matchAll(regex)) {
    const fullMatch = match[0];
    const matchIndex = match.index ?? 0;
    if (prev < matchIndex) {
      result.push({ match: false, text: text.slice(prev, matchIndex) });
    }
    if (fullMatch.length > 0) {
      result.push({ match: true, text: fullMatch });
    }
    prev = matchIndex + fullMatch.length;
  }
  if (prev < text.length) {
    result.push({ match: false, text: text.slice(prev) });
  }
  return result;
}

/**
 * Phonemizes American (`british = false`) or British (`british = true`)
 * English text for Paradee-8M using eSpeak-NG WASM + `toMisaki`.
 */
export async function phonemizeParadeeEnglish(
  rawText: string,
  british = false,
): Promise<string> {
  const text = normalizeParadeeEnglishText(rawText);
  if (!text) return "";

  const sections = splitKeepingDelimiters(text, ENGLISH_PUNCTUATION_PATTERN);
  // phonemizer's bundled eSpeak-NG exposes "en-us" (American) and "en" (British RP).
  const espeakVoice = british ? "en" : "en-us";

  // eSpeak-NG keeps global WASM state, so phonemize sections sequentially.
  const parts: string[] = [];
  for (const section of sections) {
    if (section.match) {
      parts.push(section.text);
    } else {
      const ipaLines = await espeakng(section.text, espeakVoice);
      parts.push(ipaLines.join(" "));
    }
  }

  return toMisaki(
    parts
      .join("")
      .replace(/kəkˈoːɹoʊ/g, "kˈoʊkəɹoʊ")
      .replace(/kəkˈɔːɹəʊ/g, "kˈəʊkəɹəʊ")
      .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, " ")
      .replace(/ z(?=[;:,.!?¡¿—…"()“” ]|$)/g, "z"),
    british,
  ).trim();
}

/** Keeps the phonemes the model has a token for. */
export function filterToVocab(phonemes: string, vocab: Readonly<Record<string, number>>): string {
  const kept: string[] = [];
  for (const ch of Array.from(phonemes)) {
    if (Object.prototype.hasOwnProperty.call(vocab, ch)) kept.push(ch);
  }
  return kept.join("");
}

/** Splits vocabulary-filtered phonemes into runs short enough for one model call, at spaces. */
export function splitPhonemeStringIntoRuns(
  vocabFilteredPhonemes: string,
  maxLen = PARADEE_MAX_PHONEMES,
): string[] {
  const runs: string[] = [];
  let remaining = vocabFilteredPhonemes.trim();
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf(" ", maxLen);
    if (cut <= 0) cut = maxLen;
    const head = remaining.slice(0, cut).trim();
    if (head) runs.push(head);
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) {
    runs.push(remaining);
  }
  return runs;
}
