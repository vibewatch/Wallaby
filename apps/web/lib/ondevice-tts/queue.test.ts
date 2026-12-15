import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const synthesize = vi.hoisted(() => vi.fn());
vi.mock("./client", () => ({
  OnDeviceNarrationError: class extends Error { phase = "generate"; },
  synthesizeNarrationOnDevice: synthesize,
}));

import { SpeechQueue } from "./queue";

describe("SpeechQueue", () => {
  let made = 0;
  const revoked: string[] = [];

  beforeEach(() => {
    made = 0;
    revoked.length = 0;
    synthesize.mockImplementation(async (text: string) => {
      made += 1;
      return { audio: new Blob([new Uint8Array(44 + 48_000)], { type: "audio/wav" }), words: [{ word: text, startMs: 0, endMs: 10, textStart: 0, textEnd: text.length }], device: "wasm" };
    });
    let next = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:item-${next++}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => { revoked.push(url); });
  });
  afterEach(() => vi.restoreAllMocks());

  it("makes each item once, and lets go of the ones read long ago", async () => {
    const queue = new SpeechQueue(["One.", "Two.", "Three.", "Four."].map((text) => ({ text, voice: "af_heart" })));
    const first = await queue.render(0);
    expect(first).toMatchObject({ url: "blob:item-0", durationMs: 1_000 });
    expect(await queue.render(0)).toBe(first);
    await queue.render(1);
    await queue.render(2);
    expect(made).toBe(3);

    queue.keepOnly(1, 3);
    await Promise.resolve();
    await Promise.resolve();
    expect(revoked).toEqual(["blob:item-0"]);
    // The kept ones are not made again; a forgotten one is.
    await queue.render(1);
    expect(made).toBe(3);
    await queue.render(0);
    expect(made).toBe(4);
    // After a jump back, the ones ahead are let go too.
    queue.keepOnly(0, 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(revoked).toEqual(["blob:item-0", "blob:item-2"]);
    queue.dispose();
  });

  it("reports the voice's download in whole percents, once each", async () => {
    synthesize.mockImplementation(async (text: string, { onProgress }: { onProgress?: (percent: number) => void }) => {
      for (const percent of [0, 0.2, 0.7, 1.1, 1.9, 2, 99.5, 100]) onProgress?.(percent);
      return { audio: new Blob([new Uint8Array(44 + 48_000)], { type: "audio/wav" }), words: [], device: "wasm" };
    });
    const reported: number[] = [];
    const queue = new SpeechQueue([{ text: "One.", voice: "af_heart" }], (percent) => reported.push(percent));
    await queue.render(0);
    expect(reported).toEqual([0, 1, 2, 99, 100]);
    queue.dispose();
  });
});
