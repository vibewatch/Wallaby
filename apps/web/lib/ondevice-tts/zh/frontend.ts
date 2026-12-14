/**
 * Chinese text to Kokoro v1.1-zh phonemes, ported from misaki's v1.1 Chinese front-end
 * (`zh.py`, `zh_frontend.py`; Apache-2.0, adapted from PaddleSpeech). jieba segments and tags
 * the text, pinyin-pro reads each character in context (it settles most polyphones: 银行,
 * 行不行, 长大, 还要), the tone sandhi rules of `tone-sandhi.ts` adjust the tones, and each
 * syllable becomes misaki's bopomofo-like symbols with a tone digit. Words are separated by "/",
 * punctuation keeps a few symbols the model pauses on, and Latin words go through the English
 * phonemizer the English voice uses.
 *
 * Unlike misaki, every phoneme keeps the source characters it is spoken for, so a device can
 * light up each character as the model's per-token durations reach it.
 */
import { tag } from "jieba-wasm/node";
import { pinyin } from "pinyin-pro";

import { type SourceChar, spellNumbers } from "./numbers";
import { modifiedTone, preMergeForModify, type Segment } from "./tone-sandhi";

const ZH_MAP: Readonly<Record<string, string>> = {
  b: "ㄅ", p: "ㄆ", m: "ㄇ", f: "ㄈ", d: "ㄉ", t: "ㄊ", n: "ㄋ", l: "ㄌ", g: "ㄍ", k: "ㄎ", h: "ㄏ", j: "ㄐ", q: "ㄑ",
  x: "ㄒ", zh: "ㄓ", ch: "ㄔ", sh: "ㄕ", r: "ㄖ", z: "ㄗ", c: "ㄘ", s: "ㄙ", a: "ㄚ", o: "ㄛ", e: "ㄜ", ie: "ㄝ", ai: "ㄞ",
  ei: "ㄟ", ao: "ㄠ", ou: "ㄡ", an: "ㄢ", en: "ㄣ", ang: "ㄤ", eng: "ㄥ", er: "ㄦ", i: "ㄧ", u: "ㄨ", v: "ㄩ", ii: "ㄭ",
  iii: "十", ve: "月", ia: "压", ian: "言", iang: "阳", iao: "要", in: "阴", ing: "应", iong: "用", iou: "又", ong: "中",
  ua: "穵", uai: "外", uan: "万", uang: "王", uei: "为", uen: "文", ueng: "瓮", uo: "我", van: "元", vn: "云",
};

/** Readings misaki pins over the dictionary's. */
const PHRASES: Readonly<Record<string, string[]>> = {
  开户行: ["kai1", "hu4", "hang2"],
  发卡行: ["fa4", "ka3", "hang2"],
  放款行: ["fang4", "kuan3", "hang2"],
  茧行: ["jian3", "hang2"],
  行号: ["hang2", "hao4"],
  各地: ["ge4", "di4"],
  借还款: ["jie4", "huan2", "kuan3"],
  时间为: ["shi2", "jian1", "wei2"],
  为准: ["wei2", "zhun3"],
  色差: ["se4", "cha1"],
  嗲: ["dia3"],
  呗: ["bei5"],
  不: ["bu4"],
  咗: ["zuo5"],
  嘞: ["lei5"],
  掺和: ["chan1", "huo5"],
  嗯: ["n2"],
};

const MUST_ERHUA = new Set(["小院儿", "胡同儿", "范儿", "老汉儿", "撒欢儿", "寻老礼儿", "妥妥儿", "媳妇儿"]);
// prettier-ignore
const NOT_ERHUA = new Set(
  ("虐儿 为儿 护儿 瞒儿 救儿 替儿 有儿 一儿 我儿 俺儿 妻儿 拐儿 聋儿 乞儿 患儿 幼儿 孤儿 婴儿 婴幼儿 连体儿 脑瘫儿 " +
  "流浪儿 体弱儿 混血儿 蜜雪儿 舫儿 祖儿 美儿 应采儿 可儿 侄儿 孙儿 侄孙儿 女儿 男儿 红孩儿 花儿 虫儿 马儿 鸟儿 猪儿 " +
  "猫儿 狗儿 少儿").split(" "),
);

/** Source punctuation and the model symbol it is spoken as; `pad` puts a space before or after. */
const PUNCTUATION: Readonly<Record<string, { symbol: string; pad: "after" | "before" | "none" }>> = {};
for (const ch of "、，,") (PUNCTUATION as Record<string, unknown>)[ch] = { symbol: ",", pad: "after" };
for (const ch of "。．.") (PUNCTUATION as Record<string, unknown>)[ch] = { symbol: ".", pad: "after" };
for (const [chars, symbol] of [["！!", "!"], ["？?", "?"], ["：:", ":"], ["；;", ";"]] as const) {
  for (const ch of chars) (PUNCTUATION as Record<string, unknown>)[ch] = { symbol, pad: "after" };
}
for (const ch of "«《「『【“‘") (PUNCTUATION as Record<string, unknown>)[ch] = { symbol: "“", pad: "before" };
for (const ch of "»》」』】”’") (PUNCTUATION as Record<string, unknown>)[ch] = { symbol: "”", pad: "after" };
for (const [ch, symbol, pad] of [["（", "(", "before"], ["(", "(", "before"], ["）", ")", "after"], [")", ")", "after"], ["—", "—", "none"], ["…", "…", "none"], ['"', '"', "none"]] as const) {
  (PUNCTUATION as Record<string, unknown>)[ch] = { symbol, pad };
}

const HANZI = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff〇]/;
const LATIN = /[A-Za-z]/;

/** One stretch of source text spoken as `phonemes`; a character, a number, a Latin word or punctuation. */
export interface ZhWord {
  /** UTF-16 offsets in the source text. */
  start: number;
  end: number;
  /** Index of the first phoneme in `ZhPhonemes.phonemes` (code points), and one past the last. */
  first: number;
  last: number;
  /** Punctuation is timed but not highlighted as a word. */
  punctuation: boolean;
}

export interface ZhPhonemes {
  phonemes: string;
  words: ZhWord[];
}

/** Spells English for the model; returns misaki-style English phonemes. */
export type EnglishPhonemizer = (text: string) => Promise<string>;

interface Syllable {
  initial: string;
  final: string; // with tone digit, pypinyin FINALS_TONE3 style
}

const Y_W_FINALS: Readonly<Record<string, string>> = {
  yi: "i", ya: "ia", ye: "ie", yo: "io", yao: "iao", you: "iou", yan: "ian", yin: "in", yang: "iang", ying: "ing",
  yong: "iong", yu: "v", yue: "ve", yuan: "van", yun: "vn", wu: "u", wa: "ua", wo: "uo", wai: "uai", wei: "uei",
  wan: "uan", wen: "uen", wang: "uang", weng: "ueng",
};

/** A pinyin syllable with a tone number (pinyin-pro's `num` style) as pypinyin's strict initial and final. */
export function splitSyllable(reading: string): Syllable | null {
  const match = /^([a-zü]+)([0-5])?$/.exec(reading.toLowerCase().replace(/u:/g, "ü"));
  if (!match) return null;
  const body = match[1]!.replace(/ü/g, "v");
  const toneDigit = match[2] === undefined || match[2] === "0" ? "5" : match[2];
  if (body === "n" || body === "ng" || body === "m") return { initial: "", final: `n${toneDigit}` };
  if (Y_W_FINALS[body]) return { initial: "", final: Y_W_FINALS[body] + toneDigit };
  const initial = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcs])/.exec(body)?.[1] ?? "";
  let final = body.slice(initial.length);
  if (!final) return null;
  if ("jqx".includes(initial) && initial && final.startsWith("u")) final = `v${final.slice(1)}`;
  if (final === "iu") final = "iou";
  else if (final === "ui") final = "uei";
  else if (final === "un") final = "uen";
  if (final === "i" && ["z", "c", "s"].includes(initial)) final = "ii";
  else if (final === "i" && ["zh", "ch", "sh", "r"].includes(initial)) final = "iii";
  return { initial, final: final + toneDigit };
}

function readings(text: string): string[] {
  return pinyin(text, { toneType: "num", type: "array", toneSandhi: false, v: false }) as string[];
}

function syllablesOf(word: string, context: string[] | null): (Syllable | null)[] {
  const pinned = PHRASES[word];
  if (pinned) return pinned.map(splitSyllable);
  const chars = Array.from(word);
  const read = context && context.length === chars.length ? context : readings(word);
  return chars.map((ch, i) => (ch === "嗯" ? splitSyllable("n2") : splitSyllable(read[i] ?? "")));
}

function finalsOf(word: string): string[] {
  return syllablesOf(word, null).map((syllable) => syllable?.final ?? "0");
}

/** One character's symbols: initial, final, an optional erhua R, then the tone. */
function spell(syllable: Syllable, erhua: boolean): string {
  const toneDigit = syllable.final.slice(-1);
  let final = syllable.final.slice(0, -1);
  let r = erhua ? "R" : "";
  if (erhua && final === "e" && syllable.initial) {
    final = "er";
    r = "";
  }
  const initial = syllable.initial ? ZH_MAP[syllable.initial] ?? "" : "";
  const finalSymbol = ZH_MAP[final];
  if (finalSymbol === undefined) return "";
  return initial + finalSymbol + r + toneDigit;
}

interface Piece {
  phonemes: string;
  start: number;
  end: number;
  punctuation: boolean;
  /** Text put after the piece: "/" between Chinese words, " " around Latin and after punctuation. */
  after: string;
  hanzi: boolean;
}

/** Phonemizes one run of Chinese characters (numbers already spelled out). */
function phonemizeHanziRun(run: SourceChar[]): Piece[] {
  const text = run.map((c) => c.ch).join("");
  const context = readings(text);
  const segments = preMergeForModify((tag(text, true) as { word: string; tag: string }[]).map((t): Segment => [t.word, t.tag]), finalsOf);
  const pieces: Piece[] = [];
  let offset = 0;
  for (const [word, rawPos] of segments) {
    const chars = Array.from(word);
    const sources = run.slice(offset, offset + chars.length);
    const wordContext = context.slice(offset, offset + chars.length);
    offset += chars.length;
    const pos = rawPos === "x" ? "X" : rawPos;
    const syllables = syllablesOf(word, wordContext);
    const known = syllables.every((s) => s !== null);
    let finals = syllables.map((s) => s?.final ?? "0");
    if (known) finals = modifiedTone(word, pos, finals);
    // 儿 at the end of a word is read as 'er2', and merges into the syllable before it.
    if (chars.at(-1) === "儿" && finals.at(-1) === "er1") finals[finals.length - 1] = "er2";
    const erhua = chars.length > 1 && chars.at(-1) === "儿" && ["er2", "er5"].includes(finals.at(-1)!)
      && (MUST_ERHUA.has(word) || !(NOT_ERHUA.has(word) || ["a", "j", "nr"].includes(pos)))
      && !NOT_ERHUA.has(chars.slice(-2).join(""));

    const wordPieces: Piece[] = [];
    chars.forEach((_, i) => {
      const syllable = syllables[i];
      const source = sources[i]!;
      if (erhua && i === chars.length - 1) {
        // The R lives in the previous character's symbols; 儿 is highlighted with it.
        const previous = wordPieces.at(-1);
        if (previous) previous.end = Math.max(previous.end, source.end);
        return;
      }
      const phonemes = syllable ? spell({ ...syllable, final: finals[i]! }, erhua && i === chars.length - 2) : "";
      const previous = wordPieces.at(-1);
      if (previous && previous.start === source.start && previous.end === source.end) {
        // Characters spelled from one numeral share its source range: one highlight.
        previous.phonemes += phonemes;
        return;
      }
      wordPieces.push({ phonemes, start: source.start, end: source.end, punctuation: false, after: "", hanzi: true });
    });
    const last = wordPieces.at(-1);
    if (last) last.after = "/";
    pieces.push(...wordPieces);
  }
  // A numeral split across jieba words is still one highlight.
  const merged: Piece[] = [];
  for (const piece of pieces) {
    const previous = merged.at(-1);
    if (previous && previous.start === piece.start && previous.end === piece.end) {
      previous.phonemes += previous.after === "/" ? `/${piece.phonemes}` : piece.phonemes;
      previous.after = piece.after;
    } else {
      merged.push(piece);
    }
  }
  return merged;
}

/**
 * Phonemizes Chinese text for Kokoro v1.1-zh. `english` spells Latin words. The result's
 * phonemes match misaki's output for the same text up to segmentation and dictionary differences.
 */
export async function phonemizeChinese(text: string, english: EnglishPhonemizer): Promise<ZhPhonemes> {
  const chars = spellNumbers(text);
  const pieces: Piece[] = [];
  const pad = (space: string) => {
    const last = pieces.at(-1);
    if (last && !last.after.endsWith(" ")) last.after = last.after === "/" ? space : last.after + space;
  };

  for (let i = 0; i < chars.length; ) {
    const c = chars[i]!;
    if (HANZI.test(c.ch)) {
      let j = i;
      while (j < chars.length && HANZI.test(chars[j]!.ch)) j++;
      const run = phonemizeHanziRun(chars.slice(i, j));
      const previous = pieces.at(-1);
      // Consecutive Chinese words are separated by "/"; after punctuation the space stays.
      if (previous && previous.hanzi && previous.after === "") previous.after = "/";
      pieces.push(...run);
      i = j;
      continue;
    }
    if (LATIN.test(c.ch)) {
      let j = i;
      while (j < chars.length && /[A-Za-z'’-]/.test(chars[j]!.ch)) j++;
      while (j > i + 1 && /['’-]/.test(chars[j - 1]!.ch)) j--;
      const word = chars.slice(i, j).map((s) => s.ch).join("");
      const phonemes = (await english(word)).trim();
      pad(" ");
      pieces.push({ phonemes, start: c.start, end: chars[j - 1]!.end, punctuation: false, after: " ", hanzi: false });
      i = j;
      continue;
    }
    const mark = PUNCTUATION[c.ch];
    if (mark) {
      // Runs of the same mark (…… or ——) speak once.
      let j = i + 1;
      while (j < chars.length && PUNCTUATION[chars[j]!.ch]?.symbol === mark.symbol && mark.pad === "none") j++;
      if (mark.pad === "before") pad(" ");
      const last = pieces.at(-1);
      // No word separator before a mark that follows a word: 好的! not 好的/!
      if (last && !last.punctuation && mark.pad !== "before") last.after = "";
      else if (last && last.after === "/") last.after = "";
      pieces.push({ phonemes: mark.symbol, start: c.start, end: chars[j - 1]!.end, punctuation: true, after: mark.pad === "after" ? " " : "", hanzi: false });
      i = j;
      continue;
    }
    if (/\s/.test(c.ch)) pad(" ");
    i++;
  }

  let phonemes = "";
  let length = 0;
  const words: ZhWord[] = [];
  pieces.forEach((piece, index) => {
    const symbols = Array.from(piece.phonemes);
    words.push({ start: piece.start, end: piece.end, first: length, last: length + symbols.length, punctuation: piece.punctuation });
    phonemes += piece.phonemes;
    length += symbols.length;
    const after = index === pieces.length - 1 ? "" : piece.after;
    phonemes += after;
    length += Array.from(after).length;
  });
  // Leading separators are dropped by the caller's trim; keep offsets stable by trimming only the end.
  return { phonemes, words };
}
