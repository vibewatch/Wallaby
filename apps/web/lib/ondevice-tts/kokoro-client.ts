/**
 * The Chinese natural voice in the browser. The server plans each paragraph for Kokoro v1.1-zh
 * (`GET /api/entries/:id/speech`, the same plans the apps use) and names the model's files; the
 * worker (`kokoro.worker.ts`) downloads and checks them once, then speaks each chunk. Each
 * character is timed from the model's per-token durations (`tokenTimes`, `timeAlignedWords`), as
 * the apps do, so the reader can light it up as it is heard.
 */
import { encodeWav, floatToPcm16 } from "./narration";
import type { SpeechWord } from "./types";
import { timeAlignedWords, tokenTimes, type WordTokenAlignment } from "./word-timestamps";
import type { KokoroFile, KokoroWorkerRequest, KokoroWorkerResponse } from "./kokoro.worker";

const SAMPLE_RATE = 24_000;
const PAGE = 8;

type PlannedChunk = { start: number; end: number; inputs: number[][]; aligned: boolean; words: [number, number, number, number, number][]; edges: [number, number] };
type PlannedParagraph = { index: number; text: string; chunks: PlannedChunk[] };
type PlanPage = {
  language: string;
  model: string;
  paragraphCount: number;
  from: number;
  paragraphs: PlannedParagraph[];
  download?: { model: KokoroFile; voice: KokoroFile; browserModel?: KokoroFile };
};

export type ChineseSpeechResult = { audio: Blob; words: SpeechWord[]; durationMs: number };

let worker: Worker | null = null;
let nextRequestId = 0;

function getWorker(): Worker {
  worker ??= new Worker(new URL("./kokoro.worker.ts", import.meta.url), { type: "module" });
  return worker;
}

function runChunk(request: Omit<KokoroWorkerRequest, "type" | "requestId">, onProgress?: (percent: number) => void, signal?: AbortSignal) {
  const target = getWorker();
  const requestId = ++nextRequestId;
  return new Promise<{ samples: Float32Array; durations: Float32Array }>((resolve, reject) => {
    const cleanup = () => {
      target.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => { cleanup(); reject(new DOMException("Speech stopped", "AbortError")); };
    const onMessage = (event: MessageEvent<KokoroWorkerResponse>) => {
      const message = event.data;
      if (message.requestId !== requestId) return;
      if (message.type === "loading") { onProgress?.(Math.round(message.progress)); return; }
      cleanup();
      if (message.type === "error") reject(new Error(message.message));
      else resolve({ samples: message.samples, durations: message.durations });
    };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener("abort", onAbort);
    target.addEventListener("message", onMessage);
    target.postMessage({ type: "speak", requestId, ...request } satisfies KokoroWorkerRequest);
  });
}

/** Times a chunk's planned words from its token durations; offsets are in the paragraph. */
export function chunkWords(chunk: PlannedChunk, text: string, durations: ArrayLike<number>, samples: number, offsetMs: number): SpeechWord[] {
  const times = tokenTimes(durations, samples, SAMPLE_RATE);
  if (!times || !chunk.aligned) return [];
  const alignment: WordTokenAlignment = {
    words: [],
    first: chunk.words.map((word) => word[2]),
    last: chunk.words.map((word) => word[3]),
    punct: chunk.words.map((word) => word[4]),
    edges: chunk.edges,
  };
  const { startSec, endSec } = timeAlignedWords(alignment, times.start, times.end);
  return chunk.words.map(([start, end], w) => ({
    word: text.slice(start, end),
    startMs: Math.round(offsetMs + startSec[w]! * 1000),
    endMs: Math.round(offsetMs + endSec[w]! * 1000),
    textStart: start,
    textEnd: end,
  }));
}

/** Speaks a Chinese article's paragraphs with the plans the server made for it. */
export class ChineseSpeech {
  private readonly pages = new Map<number, Promise<PlanPage>>();
  private download: PlanPage["download"] | null = null;

  constructor(private readonly entryId: string, private readonly voice: string) {}

  private page(from: number, all = false): Promise<PlanPage> {
    const key = all ? -1 : from;
    let page = this.pages.get(key);
    if (!page) {
      const query = all ? "all=1" : `from=${from}&count=${PAGE}`;
      page = fetch(`/api/entries/${encodeURIComponent(this.entryId)}/speech?voice=${encodeURIComponent(this.voice)}&${query}`, { credentials: "same-origin" })
        .then(async (response) => {
          if (!response.ok) {
            const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
            throw new Error(body?.error?.message ?? `The plan could not be fetched (HTTP ${response.status})`);
          }
          return await response.json() as PlanPage;
        });
      page.catch(() => this.pages.delete(key));
      this.pages.set(key, page);
    }
    return page;
  }

  /** The plan for the paragraph with this text, looked up by index first, then by text. */
  private async planned(index: number, text: string): Promise<PlannedParagraph | null> {
    const same = (paragraph: PlannedParagraph) => paragraph.text.replace(/\s+/g, " ").trim() === text.replace(/\s+/g, " ").trim();
    const page = await this.page(Math.floor(index / PAGE) * PAGE);
    if (page.language !== "zh" || !page.download) throw new Error("This article is not planned for the Chinese voice");
    this.download = page.download;
    const found = page.paragraphs.find((paragraph) => paragraph.index === index);
    if (found && same(found)) return found;
    // The reader split the article differently: find the paragraph by its text.
    const whole = await this.page(0, true).catch(() => null);
    return whole?.paragraphs.find(same) ?? null;
  }

  /** The paragraph's audio and character timings; null when it has nothing to speak. */
  async render(index: number, text: string, speed: number, onProgress?: (percent: number) => void, signal?: AbortSignal): Promise<ChineseSpeechResult | null> {
    const paragraph = await this.planned(index, text);
    if (!paragraph || !this.download) return null;
    const pcm: Int16Array[] = [];
    const words: SpeechWord[] = [];
    let samples = 0;
    for (const chunk of paragraph.chunks) {
      if (!chunk.inputs.length) continue;
      // Browsers run the float32 graph: int8 is far slower on ONNX Runtime's single-threaded WASM.
      const model = this.download.browserModel ?? this.download.model;
      const spoken = await runChunk({ model, voice: this.download.voice, inputs: chunk.inputs, speed }, onProgress, signal);
      words.push(...chunkWords(chunk, paragraph.text, spoken.durations, spoken.samples.length, (samples / SAMPLE_RATE) * 1000));
      pcm.push(floatToPcm16(spoken.samples));
      samples += spoken.samples.length;
    }
    if (!samples) return null;
    return { audio: encodeWav(pcm, SAMPLE_RATE), words, durationMs: (samples / SAMPLE_RATE) * 1000 };
  }
}
