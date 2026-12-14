import { describe, expect, it } from "vitest";

import { phonemizeChinese, splitSyllable } from "./frontend";
import { spellInteger, spellNumbers } from "./numbers";
import { KOKORO_ZH_VOCAB, planChineseParagraph, planZhVoice, splitChineseText } from "./plan";

const latin = async (text: string) => `[${text}]`;
const phonemes = async (text: string) => (await phonemizeChinese(text, latin)).phonemes;

describe("Chinese front-end", () => {
  // Each expected string is misaki 0.9.4's ZHG2P(version="1.1") output for the same text.
  it.each([
    ["你好，世界。", "ㄋㄧ2ㄏㄠ3, ㄕ十4ㄐㄝ4."],
    ["我们一起去银行取钱，长大以后还要学习。", "我3ㄇㄣ5/ㄧ4ㄑㄧ3/ㄑㄩ4/阴2ㄏㄤ2/ㄑㄩ3/ㄑ言2, ㄓㄤ3ㄉㄚ4/ㄧ3ㄏㄡ4/ㄏㄞ2要4/ㄒ月2ㄒㄧ2."],
    ["这个行不行，不知道", "ㄓㄜ4ㄍㄜ5/ㄒ应2ㄅㄨ5ㄒ应2, ㄅㄨ4ㄓ十1ㄉㄠ4"],
    ["一个人", "ㄧ2ㄍㄜ5/ㄖㄣ2"],
    ["我有2024年的3本书", "我2又3/ㄦ4ㄌ应2ㄦ4/ㄙㄭ4ㄋ言2/ㄉㄜ5/ㄙㄢ1/ㄅㄣ3ㄕㄨ1"],
    ["老虎很好", "ㄌㄠ2ㄏㄨ2ㄏㄣ3/ㄏㄠ3"],
    ["东西", "ㄉ中1ㄒㄧ5"],
    ["50%的人", "ㄅㄞ3ㄈㄣ1ㄓ十1ㄨ3ㄕ十2/ㄉㄜ5/ㄖㄣ2"],
    ["3.14", "ㄙㄢ1ㄉ言3/ㄧ1ㄙㄭ4"],
  ])("matches misaki for %s", async (text, expected) => {
    expect(await phonemes(text)).toBe(expected);
  });

  it("reads polyphones from context", async () => {
    expect(await phonemes("银行")).toBe("阴2ㄏㄤ2");
    expect(await phonemes("行走")).toContain("ㄒ应2");
    expect(await phonemes("长大")).toBe("ㄓㄤ3ㄉㄚ4");
    expect(await phonemes("很长")).toContain("ㄔㄤ2");
    expect(await phonemes("还要")).toBe("ㄏㄞ2要4");
    expect(await phonemes("开户行")).toBe("ㄎㄞ1ㄏㄨ4ㄏㄤ2");
    expect(await phonemes("嗯")).toBe("ㄋ2");
  });

  it("applies 一 and 不 sandhi", async () => {
    expect(await phonemes("一天")).toBe("ㄧ4ㄊ言1");
    expect(await phonemes("一万")).toBe("ㄧ2万4");
    expect(await phonemes("第一")).toBe("ㄉㄧ4ㄧ1");
    expect(await phonemes("看一看")).toBe("ㄎㄢ4ㄧ5ㄎㄢ4");
    expect(await phonemes("一零零")).toBe("ㄧ1ㄌ应2ㄌ应2");
    expect(await phonemes("不怕")).toBe("ㄅㄨ2ㄆㄚ4");
    expect(await phonemes("不好")).toBe("ㄅㄨ4ㄏㄠ3");
  });

  it("applies third-tone and neutral-tone sandhi", async () => {
    expect(await phonemes("你好")).toBe("ㄋㄧ2ㄏㄠ3");
    expect(await phonemes("老虎")).toBe("ㄌㄠ2ㄏㄨ3");
    expect(await phonemes("我们")).toBe("我3ㄇㄣ5");
    expect(await phonemes("桌子")).toBe("ㄓ我1ㄗㄭ5");
    expect(await phonemes("好的")).toBe("ㄏㄠ3/ㄉㄜ5");
  });

  it("merges erhua into the syllable before", async () => {
    const result = await phonemizeChinese("玩儿", latin);
    expect(result.phonemes).toBe("万R2");
    expect(result.words).toEqual([{ start: 0, end: 2, first: 0, last: 3, punctuation: false }]);
    expect(await phonemes("女儿")).toBe("ㄋㄩ3ㄦ2");
  });

  it("maps each character, number and Latin word to its phonemes", async () => {
    const text = "我有2个iPhone。";
    const result = await phonemizeChinese(text, latin);
    expect(result.phonemes).toBe("我2又3/ㄌ阳3ㄍㄜ5 [iPhone].");
    const symbols = Array.from(result.phonemes);
    const spoken = result.words.map((w) => [text.slice(w.start, w.end), symbols.slice(w.first, w.last).join("")]);
    expect(spoken).toEqual([["我", "我2"], ["有", "又3"], ["2", "ㄌ阳3"], ["个", "ㄍㄜ5"], ["iPhone", "[iPhone]"], ["。", "."]]);
  });

  it("splits pinyin into strict initials and finals", () => {
    expect(splitSyllable("zhi1")).toEqual({ initial: "zh", final: "iii1" });
    expect(splitSyllable("si4")).toEqual({ initial: "s", final: "ii4" });
    expect(splitSyllable("yue4")).toEqual({ initial: "", final: "ve4" });
    expect(splitSyllable("qu4")).toEqual({ initial: "q", final: "v4" });
    expect(splitSyllable("lü4")).toEqual({ initial: "l", final: "v4" });
    expect(splitSyllable("liu2")).toEqual({ initial: "l", final: "iou2" });
    expect(splitSyllable("gui4")).toEqual({ initial: "g", final: "uei4" });
    expect(splitSyllable("de0")).toEqual({ initial: "d", final: "e5" });
    expect(splitSyllable("wo3")).toEqual({ initial: "", final: "uo3" });
  });
});

describe("Chinese numbers", () => {
  it.each([
    ["0", "零"], ["10", "十"], ["15", "十五"], ["110", "一百一十"], ["1001", "一千零一"], ["1024", "一千零二十四"],
    ["10000", "一万"], ["100010", "十万零一十"], ["120000000", "一亿二千万"], ["007", "零零七"], ["13800138000", "一三八零零一三八零零零"],
  ])("spells %s as %s", (digits, expected) => {
    expect(spellInteger(digits)).toBe(expected);
  });

  it("keeps each spelled character's source range", () => {
    const chars = spellNumbers("约-3.5%，2024年1/3");
    expect(chars.map((c) => c.ch).join("")).toBe("约负百分之三点五，二零二四年三分之一");
    expect(chars.find((c) => c.ch === "负")).toMatchObject({ start: 1, end: 6 });
    expect(chars.find((c) => c.ch === "年")).toMatchObject({ start: 11, end: 12 });
    expect(spellNumbers("2-3").map((c) => c.ch).join("")).toBe("二-三");
  });
});

describe("Chinese speech plans", () => {
  it("splits at sentence ends, then at commas when a sentence is long", () => {
    const text = "第一句。第二句很长，" + "很".repeat(30) + "，" + "长".repeat(30) + "。3.14不是句号";
    const spans = splitChineseText(text, 40).map((s) => text.slice(s.start, s.end));
    expect(spans[0]).toBe("第一句。");
    expect(spans.every((span) => span.length <= 40)).toBe(true);
    expect(spans.at(-1)).toBe("3.14不是句号");
  });

  it("maps every character to tokens of the model's vocabulary", async () => {
    const text = "你好，世界！我有3本书。";
    const plan = await planChineseParagraph(2, text);
    expect(plan.index).toBe(2);
    expect(plan.chunks.map((chunk) => text.slice(chunk.start, chunk.end))).toEqual(["你好，世界！", "我有3本书。"]);
    const [first] = plan.chunks;
    const ids = new Set(Object.values(KOKORO_ZH_VOCAB));
    expect(first!.inputs).toHaveLength(1);
    const row = first!.inputs[0]!;
    expect(row[0]).toBe(0);
    expect(row.at(-1)).toBe(0);
    expect(row.slice(1, -1).every((id) => ids.has(id))).toBe(true);
    // 你 is ㄋㄧ2, the first three tokens after the pad.
    expect(first!.words[0]).toEqual([0, 1, 1, 3, -1]);
    expect(first!.words.map((w) => text.slice(w[0], w[1]))).toEqual(["你", "好", "世", "界"]);
    expect(first!.aligned).toBe(true);
    expect(first!.edges).toEqual([1, row.length - 2]);
    const second = plan.chunks[1]!;
    expect(second.words.map((w) => text.slice(w[0], w[1]))).toEqual(["我", "有", "3", "本", "书"]);
    for (const [, , from, to] of second.words) expect(to).toBeGreaterThanOrEqual(from);
  });

  it("picks a Chinese voice", () => {
    expect(planZhVoice("zm_010")).toEqual({ id: "zm_010", index: 4 });
    expect(planZhVoice("af_heart")).toEqual({ id: "zf_001", index: 0 });
  });
});
