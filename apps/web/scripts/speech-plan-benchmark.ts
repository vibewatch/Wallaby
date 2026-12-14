/**
 * Times the first speech plan for a long article (240 paragraphs of about 60 words), the case the
 * plan cache exists for, and reads it back from the gzipped form the cache stores. Results are
 * recorded in docs/architecture/listening.md.
 *
 *   npx tsx scripts/speech-plan-benchmark.ts [paragraphs]
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { planParagraph, planVoice, type ParadeeConfig, type PlannedParagraph } from "@/lib/ondevice-tts/speech-plan";

const count = Number(process.argv[2] ?? 240);
const config = JSON.parse(await readFile(path.join(import.meta.dirname, "..", "public", "tts", "paradee-8m-v1.3", "config.json"), "utf8")) as ParadeeConfig;
const sentences = [
  "Tides rise and fall twice a day, roughly every twelve hours and 25 minutes.",
  "The Moon's gravity pulls the ocean toward it, while on the far side of Earth the water bulges away.",
  "In 1687, Isaac Newton explained why; sailors had simply learned when to leave port.",
  "Spring tides, near the new and full Moon, reach higher and fall lower than neap tides do.",
];
const paragraphs = Array.from({ length: count }, (_, index) => `${index + 1}. ${sentences[index % 4]} ${sentences[(index + 1) % 4]} ${sentences[(index + 2) % 4]}`);
const voice = planVoice(config, "af_heart");

// The first call loads eSpeak-NG's WASM; time it apart from the article.
let started = performance.now();
await planParagraph(0, "Warm up.", config, voice);
const warmUp = performance.now() - started;

started = performance.now();
const planned: PlannedParagraph[] = [];
for (const [index, text] of paragraphs.entries()) planned.push(await planParagraph(index, text, config, voice));
const firstPlan = performance.now() - started;

const json = JSON.stringify(planned);
started = performance.now();
const stored = gzipSync(json);
JSON.parse(gunzipSync(stored).toString("utf8"));
const roundTrip = performance.now() - started;

const characters = paragraphs.reduce((sum, text) => sum + text.length, 0);
console.log(JSON.stringify({
  paragraphs: count,
  characters,
  warmUpMs: Math.round(warmUp),
  firstPlanMs: Math.round(firstPlan),
  perParagraphMs: Math.round(firstPlan / count),
  planJsonBytes: Buffer.byteLength(json),
  gzippedBytes: stored.length,
  gzipRoundTripMs: Math.round(roundTrip),
  node: process.version,
}, null, 2));
