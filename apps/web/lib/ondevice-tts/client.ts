/**
 * Main-thread client for on-device narration.
 *
 * Owns one long-lived worker (the model stays warm across articles) and gathers
 * its streamed chunks into one WAV file per text, encoded once at the end.
 */
import type { SpeechWord } from "./types";
import { encodeWav, floatToPcm16, toSpeechWords } from "./narration";
import { DEFAULT_PARADEE_VOICE } from "./voices";
import type { OnDeviceWorkerRequest, OnDeviceWorkerResponse, RuntimeDevice } from "./types";

export type OnDeviceNarration = {
  audio: Blob;
  words: SpeechWord[];
  device: RuntimeDevice;
};

export type OnDeviceNarrationOptions = {
  voice?: string;
  speed?: number;
  signal?: AbortSignal;
  /** Model download progress, 0–100, on first use. */
  onProgress?: (percent: number) => void;
};

export class OnDeviceNarrationError extends Error {
  readonly phase: "load" | "generate";

  constructor(message: string, phase: "load" | "generate") {
    super(message);
    this.name = "OnDeviceNarrationError";
    this.phase = phase;
  }
}

let worker: Worker | null = null;
let nextRequestId = 0;

/** Web Workers + WebAssembly are the minimum; WebGPU is optional. */
export function isOnDeviceTtsSupported(): boolean {
  return typeof window !== "undefined" && typeof Worker !== "undefined" && typeof WebAssembly === "object";
}

function getWorker(): Worker {
  worker ??= new Worker(new URL("./paradee.worker.ts", import.meta.url), { type: "module" });
  return worker;
}

/**
 * Synthesizes `text` on device. Resolves with the whole text's audio; rejects
 * with `OnDeviceNarrationError` on model-load or synthesis failure, or with
 * an `AbortError` when `signal` aborts.
 */
export function synthesizeNarrationOnDevice(
  text: string,
  { voice = DEFAULT_PARADEE_VOICE, speed = 1, signal, onProgress }: OnDeviceNarrationOptions = {},
): Promise<OnDeviceNarration> {
  const ttsWorker = getWorker();
  const requestId = ++nextRequestId;

  return new Promise((resolve, reject) => {
    const pcmChunks: Int16Array[] = [];
    const words: SpeechWord[] = [];
    let sampleRate = 24_000;
    let totalSamples = 0;
    let device: RuntimeDevice = "wasm";

    const cleanup = () => {
      ttsWorker.removeEventListener("message", onMessage);
      ttsWorker.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };

    function onMessage(event: MessageEvent<OnDeviceWorkerResponse>) {
      const message = event.data;
      if (message.requestId !== requestId) return;
      switch (message.type) {
        case "loading":
          onProgress?.(message.progress);
          break;
        case "ready":
          device = message.device;
          break;
        case "chunk":
          sampleRate = message.sampleRate;
          pcmChunks.push(floatToPcm16(message.samples));
          totalSamples += message.samples.length;
          words.push(...toSpeechWords(message.words));
          break;
        case "complete":
          cleanup();
          if (totalSamples === 0) {
            reject(new OnDeviceNarrationError("No speakable text", "generate"));
            return;
          }
          resolve({ audio: encodeWav(pcmChunks, sampleRate), words, device });
          break;
        case "error":
          cleanup();
          reject(new OnDeviceNarrationError(message.error, message.phase));
          break;
        default:
          break;
      }
    }

    function onError() {
      cleanup();
      // A crashed worker cannot be reused.
      worker?.terminate();
      worker = null;
      reject(new OnDeviceNarrationError("On-device narration worker failed", "load"));
    }

    function onAbort() {
      cleanup();
      ttsWorker.postMessage({ type: "cancel", requestId } satisfies OnDeviceWorkerRequest);
      reject(new DOMException("On-device narration aborted", "AbortError"));
    }

    if (signal?.aborted) {
      onAbort();
      return;
    }
    ttsWorker.addEventListener("message", onMessage);
    ttsWorker.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
    ttsWorker.postMessage({ type: "synthesize", requestId, text, voice, speed } satisfies OnDeviceWorkerRequest);
  });
}
