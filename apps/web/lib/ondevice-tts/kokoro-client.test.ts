import { describe, expect, it } from "vitest";

import { chunkWords } from "./kokoro-client";
import { planChineseParagraph } from "./zh/plan";

describe("Chinese read-along in the browser", () => {
  it("times each character from the model's token durations", async () => {
    const text = "你好，世界！";
    const [chunk] = (await planChineseParagraph(0, text)).chunks;
    const tokens = chunk!.inputs[0]!.length;
    // Every token lasts 4 frames (100 ms at 24 kHz), as the model reports them.
    const durations = Array.from({ length: tokens }, () => 4);
    const words = chunkWords(chunk as Parameters<typeof chunkWords>[0], text, durations, tokens * 2_400, 1_000);
    expect(words.map((word) => word.word)).toEqual(["你", "好", "世", "界"]);
    // 你 is tokens 1–3 (ㄋ ㄧ 2), after the 100 ms pad, and the chunk starts 1 s into the paragraph.
    expect(words[0]).toMatchObject({ startMs: 1_100, endMs: 1_400, textStart: 0, textEnd: 1 });
    for (let i = 1; i < words.length; i++) expect(words[i]!.startMs).toBeGreaterThanOrEqual(words[i - 1]!.endMs);
    expect(words.at(-1)!.endMs).toBeLessThanOrEqual(1_000 + tokens * 100);
  });
});
