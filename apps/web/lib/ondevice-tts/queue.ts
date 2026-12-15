/**
 * Speaks a list of texts (an article's paragraphs, or a podcast's turns) with the on-device voice
 * (Paradee-8M for English; Kokoro v1.1-zh for a Chinese article, from the server's plans),
 * one item at a time. Items render in order through the single worker; asking for one also queues
 * nothing else, so callers prefetch the next item while the current one plays.
 */
import { OnDeviceNarrationError, synthesizeNarrationOnDevice, type OnDeviceNarration } from "./client";
import type { ChineseSpeech } from "./kokoro-client";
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

  /** When set, items are an article's paragraphs read by the Chinese voice from the server's plans. */
  private readonly chinese?: ChineseSpeech;

  constructor(items: readonly SpeechItem[], onProgress?: (percent: number) => void, chinese?: ChineseSpeech) {
    this.items = items;
    // The workers report each piece of the model download (thousands of them); players redraw only
    // when the whole percent they show changes.
    let shown = -1;
    this.onProgress = onProgress && ((percent) => {
      const whole = Math.floor(percent);
      if (whole === shown) return;
      shown = whole;
      onProgress(whole);
    });
    this.chinese = chinese;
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
    const run = () => (this.chinese ? this.speakChinese(index, item) : this.synthesize(item));
    // The worker serves one request at a time, and a newer request would supersede an older one.
    const pending = this.chain.then(run, run);
    this.chain = pending.catch(() => undefined);
    this.rendered.set(index, pending);
    // A failed render is forgotten, unless the item was let go and is being made again since.
    pending.catch(() => { if (this.rendered.get(index) === pending) this.rendered.delete(index); });
    return pending;
  }

  /**
   * Lets go of the audio of items outside `from`..`to` (behind the reader, or ahead after a jump
   * back), so a long article doesn't keep all of its speech (about 3 MB a minute) while it is read.
   * They are made again if asked for.
   */
  keepOnly(from: number, to: number): void {
    for (const [item, rendered] of this.rendered) {
      if (item >= from && item <= to) continue;
      this.rendered.delete(item);
      void rendered.then(({ url }) => {
        if (!url) return;
        URL.revokeObjectURL(url);
        this.urls.delete(url);
      }, () => undefined);
    }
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

  private async speakChinese(index: number, item: SpeechItem): Promise<RenderedSpeech> {
    if (this.controller.signal.aborted) throw new DOMException("Speech stopped", "AbortError");
    const spoken = await this.chinese!.render(index, item.text, 1, this.onProgress, this.controller.signal);
    if (!spoken) return { url: "", audio: null, words: [], durationMs: 0 };
    const url = URL.createObjectURL(spoken.audio);
    this.urls.add(url);
    return { url, audio: spoken.audio, words: spoken.words, durationMs: spoken.durationMs };
  }

  private async synthesize(item: SpeechItem): Promise<RenderedSpeech> {
    if (this.controller.signal.aborted) throw new DOMException("Speech stopped", "AbortError");
    let spoken: OnDeviceNarration;
    try {
      spoken = await synthesizeNarrationOnDevice(item.text, { voice: item.voice, signal: this.controller.signal, onProgress: this.onProgress });
    } catch (error) {
      if (error instanceof OnDeviceNarrationError && error.phase === "generate" && error.message === "No speakable text") {
        return { url: "", audio: null, words: [], durationMs: 0 };
      }
      throw error;
    }
    const url = URL.createObjectURL(spoken.audio);
    this.urls.add(url);
    const durationMs = ((spoken.audio.size - WAV_HEADER_BYTES) / 2 / SAMPLE_RATE) * 1_000;
    return { url, audio: spoken.audio, words: spoken.words, durationMs };
  }
}
