/**
 * Speaks a list of texts (an article's paragraphs, or a podcast's turns) with the on-device voice,
 * one item at a time. Items render in order through the single worker; asking for one also queues
 * nothing else, so callers prefetch the next item while the current one plays.
 */
import { OnDeviceNarrationError, synthesizeNarrationOnDevice, type OnDeviceNarrationSnapshot } from "./client";
import { encodeWav } from "./narration";
import type { SpeechWord } from "./types";

export type SpeechItem = { text: string; voice: string };
/** A rendered item; `url` is empty for text with nothing speakable, which players skip. */
export type RenderedSpeech = { url: string; audio: Blob | null; words: SpeechWord[]; durationMs: number };

const WAV_HEADER_BYTES = 44;
const SAMPLE_RATE = 24_000;

export class SpeechQueue {
  private readonly items: readonly SpeechItem[];
  private readonly rendered = new Map<number, Promise<RenderedSpeech>>();
  private readonly urls = new Set<string>();
  private readonly controller = new AbortController();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly onProgress?: (percent: number) => void;

  constructor(items: readonly SpeechItem[], onProgress?: (percent: number) => void) {
    this.items = items;
    this.onProgress = onProgress;
  }

  get length(): number {
    return this.items.length;
  }

  /** The item's audio and word timings; rendering is shared, so asking twice costs nothing. */
  render(index: number): Promise<RenderedSpeech> {
    const existing = this.rendered.get(index);
    if (existing) return existing;
    const item = this.items[index];
    if (!item) return Promise.reject(new RangeError(`No item ${index}`));
    const run = () => this.synthesize(item);
    // The worker serves one request at a time, and a newer request would supersede an older one.
    const pending = this.chain.then(run, run);
    this.chain = pending.catch(() => undefined);
    this.rendered.set(index, pending);
    pending.catch(() => this.rendered.delete(index));
    return pending;
  }

  /** Every item, in order, as one WAV file. */
  async combined(): Promise<Blob> {
    const parts: Int16Array[] = [];
    for (let index = 0; index < this.items.length; index++) {
      const { audio } = await this.render(index);
      if (audio) parts.push(new Int16Array((await audio.arrayBuffer()).slice(WAV_HEADER_BYTES)));
    }
    return encodeWav(parts, SAMPLE_RATE);
  }

  dispose(): void {
    this.controller.abort();
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls.clear();
    this.rendered.clear();
  }

  private async synthesize(item: SpeechItem): Promise<RenderedSpeech> {
    if (this.controller.signal.aborted) throw new DOMException("Speech stopped", "AbortError");
    let final: OnDeviceNarrationSnapshot | null = null;
    try {
      await synthesizeNarrationOnDevice(item.text, {
        voice: item.voice,
        signal: this.controller.signal,
        onProgress: this.onProgress,
        onSnapshot: (snapshot) => {
          if (snapshot.complete) final = snapshot;
        },
      });
    } catch (error) {
      if (error instanceof OnDeviceNarrationError && error.phase === "generate" && error.message === "No speakable text") {
        return { url: "", audio: null, words: [], durationMs: 0 };
      }
      throw error;
    }
    const snapshot = final as OnDeviceNarrationSnapshot | null;
    if (!snapshot) return { url: "", audio: null, words: [], durationMs: 0 };
    const url = URL.createObjectURL(snapshot.audio);
    this.urls.add(url);
    const durationMs = ((snapshot.audio.size - WAV_HEADER_BYTES) / 2 / SAMPLE_RATE) * 1_000;
    return { url, audio: snapshot.audio, words: snapshot.words, durationMs };
  }
}
