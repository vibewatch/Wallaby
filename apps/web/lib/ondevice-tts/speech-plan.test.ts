/**
 * Speech plans for devices that run the model themselves must time words exactly as the
 * browser does: same phonemes, same model inputs, same word-to-token alignment.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

import { filterToVocab, phonemizeParadeeEnglish, splitPhonemeStringIntoRuns } from "@/lib/ondevice-tts/paradee-phonemes";
import { planParagraph, planVoice, type ParadeeConfig, type PlannedChunk } from "@/lib/ondevice-tts/speech-plan";
import { buildChunkAlignment, splitTextWithOffsets, timeAlignedWords, tokenTimes } from "@/lib/ondevice-tts/word-timestamps";

const configPath = `${import.meta.dirname}/../../public/tts/paradee-8m-v1.3/config.json`;
const config = existsSync(configPath) ? (JSON.parse(readFileSync(configPath, "utf8")) as ParadeeConfig) : null;

const paragraph = "On 12 March 2024, Dr. Smith paid $3.50 — twice — for the 2nd edition. Why? Nobody knows; the shop said so.";

/** Deterministic stand-in duration frames, one per token. */
function frames(count: number): number[] {
  return Array.from({ length: count }, (_, i) => ((i * 7) % 5) + 0.5 + (i % 3) * 0.25);
}

/** The words a device times from a plan, in milliseconds, as `SpeechTiming.kt` does. */
function deviceWords(chunk: PlannedChunk, durations: number[], samples: number, offsetSeconds: number, sampleRate: number) {
  const times = tokenTimes(durations, samples, sampleRate)!;
  const alignment = {
    words: [],
    first: chunk.words.map((word) => word[2]),
    last: chunk.words.map((word) => word[3]),
    punct: chunk.words.map((word) => word[4]),
    edges: chunk.edges,
  };
  const { startSec, endSec } = timeAlignedWords(alignment, times.start, times.end);
  let previous = Math.round(offsetSeconds * 1000);
  return chunk.words.map((word, w) => {
    const startMs = Math.max(previous, Math.round((offsetSeconds + startSec[w]!) * 1000));
    const endMs = Math.max(startMs, Math.round((offsetSeconds + endSec[w]!) * 1000));
    previous = endMs;
    return { charStart: word[0], charEnd: word[1], startMs, endMs };
  });
}

describe.skipIf(!config)("speech plans", () => {
  test("picks the voice's model index, defaulting to Heart", () => {
    expect(planVoice(config!, "bm_fable")).toEqual({ id: "bm_fable", index: config!.voices.indexOf("bm_fable") });
    expect(planVoice(config!, "nobody").id).toBe("af_heart");
    expect(planVoice(config!, null).id).toBe("af_heart");
  });

  for (const voiceId of ["af_heart", "bf_isabella"]) {
    test(`gives the model the browser's inputs and times words the same way (${voiceId})`, async () => {
      const voice = planVoice(config!, voiceId);
      const planned = await planParagraph(3, paragraph, config!, voice);
      const spans = splitTextWithOffsets(paragraph, 200);
      expect(planned.index).toBe(3);
      expect(planned.chunks.map((chunk) => [chunk.start, chunk.end])).toEqual(spans.map((span) => [span.charStart, span.charEnd]));

      let samplesBefore = 0;
      let wordIndex = 0;
      for (const [index, chunk] of planned.chunks.entries()) {
        const span = spans[index]!;
        const runs = splitPhonemeStringIntoRuns(filterToVocab(await phonemizeParadeeEnglish(span.text, voiceId.startsWith("b")), config!.vocab));
        const tokens = runs.flatMap((run) => ["$", ...Array.from(run), "$"]);
        expect(chunk.inputs.flat()).toEqual(tokens.map((token) => (token === "$" ? 0 : config!.vocab[token])));
        expect(chunk.aligned).toBe(true);

        const durations = frames(tokens.length);
        const samples = 24_000 + index * 1_234;
        const browser = buildChunkAlignment({
          chunkIndex: index, span, tokens, durations, chunkSamples: samples,
          totalSamplesBeforeChunk: samplesBefore, sampleRate: 24_000, startingWordIndex: wordIndex,
        }).words;
        const device = deviceWords(chunk, durations, samples, samplesBefore / 24_000, 24_000);
        expect(device).toEqual(browser.map(({ charStart, charEnd, startMs, endMs }) => ({ charStart, charEnd, startMs, endMs })));
        samplesBefore += samples;
        wordIndex += browser.length;
      }
    });
  }

  test("an unspeakable chunk keeps its words for proportional timing", async () => {
    const planned = await planParagraph(0, "— … —", config!, planVoice(config!, "af_heart"));
    for (const chunk of planned.chunks) {
      if (chunk.aligned) continue;
      expect(chunk.words.every((word) => word[2] === -1 && word[3] === -1)).toBe(true);
    }
  });
});
