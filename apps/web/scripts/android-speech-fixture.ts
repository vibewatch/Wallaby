/**
 * Writes the Android app's speech test fixture: one paragraph planned the way the server plans
 * it for the app (`speech-plan.ts`), the duration frames and sample counts the same model gives
 * in the browser (ONNX Runtime WASM), and the word times the browser shows. The app's unit
 * tests check its timing reproduces them and its own model run agrees.
 *
 *   npm run tts:android-fixture -w @wallaby/web
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { ParadeeTTS } from "@/lib/ondevice-tts/paradee";
import { planParagraph, planVoice, type ParadeeConfig } from "@/lib/ondevice-tts/speech-plan";
import { buildChunkAlignment, splitTextWithOffsets } from "@/lib/ondevice-tts/word-timestamps";

const modelDirectory = path.join(import.meta.dirname, "..", "public", "tts", "paradee-8m-v1.3");
const output = path.join(import.meta.dirname, "..", "..", "android", "app", "src", "test", "resources", "speech", "fixture.json");

const text = "Tides rise and fall twice a day — roughly every twelve hours and 25 minutes. "
  + "The Moon's gravity pulls the ocean toward it, while on the far side of Earth the water bulges away. "
  + "In 1687, Isaac Newton explained why; sailors had simply learned when to leave port.";

const config = JSON.parse(await readFile(path.join(modelDirectory, "config.json"), "utf8")) as ParadeeConfig;
const tts = await ParadeeTTS.fromBytes(config, new Uint8Array(await readFile(path.join(modelDirectory, "paradee_int8.onnx"))), "wasm");
try {
  const cases = [];
  for (const voiceId of ["af_heart", "bm_fable"]) {
    const voice = planVoice(config, voiceId);
    const paragraph = await planParagraph(0, text, config, voice);
    const spans = splitTextWithOffsets(text, 200);
    let samplesBefore = 0;
    let wordIndex = 0;
    const chunks = [];
    for (const [index, span] of spans.entries()) {
      const generated = await tts.generate(span.text, { voice: voiceId, speed: 1 });
      const planned = paragraph.chunks[index]!;
      if (generated.tokens!.length !== planned.inputs.flat().length) throw new Error("The plan and the browser disagree on tokens");
      const words = buildChunkAlignment({
        chunkIndex: index, span, tokens: generated.tokens, durations: generated.durations, chunkSamples: generated.samples.length,
        totalSamplesBeforeChunk: samplesBefore, sampleRate: generated.sampleRate, startingWordIndex: wordIndex,
      }).words;
      chunks.push({
        samples: generated.samples.length,
        durations: Array.from(generated.durations!, (value) => Math.round(value * 1e4) / 1e4),
        words: words.map(({ charStart, charEnd, startMs, endMs }) => [charStart, charEnd, startMs, endMs]),
      });
      samplesBefore += generated.samples.length;
      wordIndex += words.length;
    }
    cases.push({ voice, paragraph, browser: chunks });
  }
  await writeFile(output, `${JSON.stringify({ sampleRate: tts.sampleRate, cases }, null, 1)}\n`);
  console.log(`Wrote ${path.relative(process.cwd(), output)}`);
} finally {
  await tts.dispose();
}
