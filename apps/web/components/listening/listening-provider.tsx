"use client";

/**
 * Listening, for the whole app: one player that lives in the library's layout, so narration (and
 * the natural voice's worker) keeps going while the reader moves between the library, the queue,
 * and articles. The reader page attaches its paragraphs so the one being read is highlighted;
 * anywhere else the bar works as a mini player. The player reports the listening position, plays
 * the listen queue in order, honours the sleep timer, and answers the lock screen and headphone
 * buttons through the Media Session API.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import type { FeatureAccess } from "@/components/studio/upgrade-note";
import { useListenMetrics } from "@/components/studio/use-listen-metrics";
import { blockText, rangeForTextOffsets, readableBlocks } from "@/lib/ai/blocks";
import { SleepTimer, type SleepChoice } from "@/lib/listening/sleep-timer";
import { Throttle } from "@/lib/listening/throttle";
import { scrollBehavior } from "@/lib/motion";
import { isOnDeviceTtsSupported } from "@/lib/ondevice-tts/client";
import { ChineseSpeech } from "@/lib/ondevice-tts/kokoro-client";
import { SpeechQueue, type RenderedSpeech } from "@/lib/ondevice-tts/queue";
import { speechLanguageOf } from "@/lib/ondevice-tts/speech-models";
import { DEFAULT_PARADEE_VOICE, isParadeeEnglishVoice } from "@/lib/ondevice-tts/voices";

export type Mode = "browser" | "natural";
type Preference = { mode: Mode; voice: string; speed: number };
type Speaker = "host" | "guest";

export type Track =
  | { kind: "entry"; id: string; title: string; domain: string | null; image: string | null; language: string | null; paragraphs: string[] }
  | { kind: "artifact"; id: string; title: string; turns: { speaker: Speaker; text: string }[] };

/** A queue item as the API returns it, with what the player needs. */
export type QueueItemJson = {
  id: string;
  position: number;
  addedAt: string;
  entry: { id: string; title: string; domain: string | null; previewImage: string | null; language: string | null; readingTime: number } | null;
  artifact: { id: string; title: string | null; status: string; content: unknown } | null;
};

export const speeds = [0.8, 1, 1.15, 1.3, 1.5];
const preferenceKey = "wallaby:listen";
/** The CSS Custom Highlight the spoken word is drawn with (see studio.css). */
const wordHighlight = "wallaby-spoken-word";
/** The web podcast player's voices: one American, one British. */
const podcastVoices: Record<Speaker, string> = { host: "af_heart", guest: "bm_fable" };

function readPreference(): Preference {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? "{}") as Partial<Preference>;
    return {
      mode: saved.mode === "natural" ? "natural" : "browser",
      voice: typeof saved.voice === "string" && isParadeeEnglishVoice(saved.voice) ? saved.voice : DEFAULT_PARADEE_VOICE,
      speed: typeof saved.speed === "number" && speeds.includes(saved.speed) ? saved.speed : 1,
    };
  } catch {
    return { mode: "browser", voice: DEFAULT_PARADEE_VOICE, speed: 1 };
  }
}

/** The natural voice speaks English and Chinese; articles in other languages use the browser's voices. */
export function naturalVoiceSpeaks(language: string | null): boolean {
  return speechLanguageOf(language) !== null;
}

/** Browsers stop long utterances early, so long paragraphs are spoken a few sentences at a time. */
function utterancesFor(text: string): string[] {
  if (text.length <= 280) return [text];
  const parts: string[] = [];
  let current = "";
  for (const sentence of text.match(/[^.!?。！？]+[.!?。！？]*\s*/g) ?? [text]) {
    if (current && current.length + sentence.length > 280) { parts.push(current); current = ""; }
    current += sentence;
  }
  if (current) parts.push(current);
  return parts;
}

type HighlightApi = { registry: { set(name: string, highlight: unknown): void; delete(name: string): void }; Highlight: new (...ranges: Range[]) => unknown };
function highlightApi(): HighlightApi | null {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightApi["registry"] } | undefined)?.highlights;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightApi["Highlight"] }).Highlight;
  return registry && Highlight ? { registry, Highlight } : null;
}

function trackTexts(track: Track): string[] {
  return track.kind === "entry" ? track.paragraphs : track.turns.map((turn) => turn.text);
}

/** The paragraphs of saved article HTML, split the way the reader and the server split them. */
function htmlParagraphs(html: string): string[] {
  const body = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;
  const blocks = readableBlocks(body).map(blockText);
  if (blocks.length) return blocks;
  const text = blockText(body);
  return text ? [text] : [];
}

/**
 * Loads what a queue item needs to play, and the paragraph to start at: where it was left, on any
 * device, unless it was listened to the end. Null when it cannot be played (yet).
 */
async function trackForItem(item: QueueItemJson): Promise<{ track: Track; from: number } | null> {
  if (item.entry) {
    const response = await fetch(`/api/entries/${item.entry.id}?include=content`);
    if (!response.ok) return null;
    const entry = await response.json() as { id: string; title: string; domain: string | null; previewImage: string | null; language: string | null; content: string; listenParagraph: number | null };
    const paragraphs = htmlParagraphs(entry.content);
    const left = entry.listenParagraph ?? 0;
    return { track: { kind: "entry", id: entry.id, title: entry.title, domain: entry.domain, image: entry.previewImage, language: entry.language, paragraphs }, from: left > 0 && left < paragraphs.length ? left : 0 };
  }
  const segments = (item.artifact?.content as { segments?: { speaker: Speaker; text: string }[] } | null)?.segments;
  if (!item.artifact || item.artifact.status !== "ready" || !segments?.length) return null;
  return { track: { kind: "artifact", id: item.artifact.id, title: item.artifact.title ?? "Audio overview", turns: segments }, from: 0 };
}

function sameTrack(item: QueueItemJson, track: Track): boolean {
  return track.kind === "entry" ? item.entry?.id === track.id : item.artifact?.id === track.id;
}

type ListeningContext = {
  track: Track | null;
  current: number;
  total: number;
  playing: boolean;
  loading: number | null;
  error: string | null;
  notice: string | null;
  mode: Mode;
  speed: number;
  naturalVoice: string;
  browserVoices: SpeechSynthesisVoice[];
  browserVoice: string;
  naturalAccess: FeatureAccess;
  naturalBlocked: boolean;
  naturalReason: string;
  sleep: SleepChoice | null;
  /** When a timed sleep stop comes (epoch milliseconds); the bar counts down to it itself. */
  sleepEndsAt: number | null;
  queueVersion: number;
  play(track: Track, from?: number): void;
  playQueue(itemId?: string): Promise<void>;
  toggle(): void;
  jump(index: number): void;
  close(): void;
  switchMode(mode: Mode): void;
  chooseNaturalVoice(voice: string): void;
  chooseBrowserVoice(name: string): void;
  chooseSpeed(speed: number): void;
  setSleep(choice: SleepChoice | null): void;
  /** The open article: `findBlocks` returns its paragraphs, looked up again whenever the page replaced them. */
  attachReader(entryId: string, findBlocks: () => Element[]): () => void;
  queueChanged(): void;
};

const Context = createContext<ListeningContext | null>(null);

export function useListening(): ListeningContext {
  const value = useContext(Context);
  if (!value) throw new Error("useListening needs a ListeningProvider");
  return value;
}

/** For components that also render outside the library, where nothing plays. */
/**
 * Tells the player the listen queue changed, outside a provider too (then it does nothing). Its own
 * context never changes, so the many buttons that use it (one per library card) are not redrawn
 * with every paragraph the player moves to.
 */
const QueueChangedContext = createContext<() => void>(() => {});
export function useQueueChanged(): () => void {
  return useContext(QueueChangedContext);
}

export function ListeningProvider({ children, naturalAccess: givenAccess, autoArchiveListened }: { children: React.ReactNode; naturalAccess: FeatureAccess; autoArchiveListened: boolean }) {
  // The layout passes a new object with each server render (any action in the library); the player
  // and everything that listens to it are redrawn only when the access itself changes.
  const { available, included, planName } = givenAccess;
  const naturalAccess = useMemo<FeatureAccess>(() => ({ available, included, planName }), [available, included, planName]);
  const [track, setTrack] = useState<Track | null>(null);
  const [current, setCurrent] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("browser");
  const [speed, setSpeed] = useState(1);
  const [naturalVoice, setNaturalVoice] = useState<string>(DEFAULT_PARADEE_VOICE);
  const [browserVoices, setBrowserVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [browserVoice, setBrowserVoice] = useState("");
  const [supported, setSupported] = useState(true);
  const [sleep, setSleepChoice] = useState<SleepChoice | null>(null);
  const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null);
  const [queueVersion, setQueueVersion] = useState(0);
  // Listening time and completions for the instance's own metrics; `playing` already tracks pauses.
  const { completed } = useListenMetrics(track?.kind === "entry" ? track.id : undefined, playing);

  const audioRef = useRef<HTMLAudioElement>(null);
  const trackRef = useRef<Track | null>(null);
  const currentRef = useRef(0);
  const modeRef = useRef<Mode>("browser");
  const settingsRef = useRef({ speed: 1, naturalVoice: DEFAULT_PARADEE_VOICE as string, browserVoice: "", voices: [] as SpeechSynthesisVoice[], autoArchiveListened });
  const sessionRef = useRef(0);
  const speechRef = useRef<SpeechQueue | null>(null);
  const spokenRef = useRef<{ index: number; speech: RenderedSpeech } | null>(null);
  // The word marked last, so the article is redrawn only when the spoken word changes.
  const markedWord = useRef<object | null>(null);
  /** The paragraph element the marked word is in: the article's markup is rebuilt when a highlight is added. */
  const markedBlock = useRef<Element | null>(null);
  const readerRef = useRef<{ entryId: string; blocks: Element[]; findBlocks: () => Element[] } | null>(null);
  const sleepRef = useRef<SleepTimer | null>(null);
  const volumeRef = useRef(1);
  const reporterRef = useRef<Throttle<{ entryId: string; paragraph: number; archive?: boolean }> | null>(null);
  const pauseRef = useRef<() => void>(() => {});
  /** The open article's blocks, as state too so the click-to-jump listener follows it. */
  const [reader, setReader] = useState<{ entryId: string; blocks: Element[] } | null>(null);
  const [blocksVersion, setBlocksVersion] = useState(0);

  useEffect(() => {
    settingsRef.current = { speed, naturalVoice, browserVoice, voices: browserVoices, autoArchiveListened };
  }, [autoArchiveListened, browserVoice, browserVoices, naturalVoice, speed]);

  // Saved choices live in this browser only.
  useEffect(() => {
    const preference = readPreference();
    /* eslint-disable react-hooks/set-state-in-effect -- localStorage and feature checks exist only after hydration */
    setSupported(isOnDeviceTtsSupported());
    setNaturalVoice(preference.voice);
    setSpeed(preference.speed);
    setMode(preference.mode);
    modeRef.current = preference.mode;
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const remember = useCallback((change: Partial<Preference>) => {
    try {
      localStorage.setItem(preferenceKey, JSON.stringify({ ...readPreference(), ...change }));
    } catch {
      // Storage is unavailable; the choice lasts for this page.
    }
  }, []);

  // Browser voices load asynchronously in most browsers.
  const language = track?.kind === "entry" ? track.language : null;
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const load = () => {
      const all = window.speechSynthesis.getVoices();
      const prefix = (language ?? document.documentElement.lang ?? "en").slice(0, 2).toLowerCase();
      const matching = all.filter((voice) => voice.lang.toLowerCase().startsWith(prefix));
      setBrowserVoices(matching.length ? matching : all);
    };
    load();
    window.speechSynthesis.addEventListener?.("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", load);
  }, [language]);

  // The listening position goes to the server at most every five seconds, and when pausing or leaving.
  // Reports go one after another: the server stores the paragraph as given, so a slow earlier report
  // overtaken by a later one would move the position back.
  useEffect(() => {
    let sending: Promise<unknown> = Promise.resolve();
    const reporter = new Throttle<{ entryId: string; paragraph: number; archive?: boolean }>(({ entryId, paragraph, archive }, leaving) => {
      const body = JSON.stringify({ paragraph, ...(archive ? { archive } : {}) });
      const url = `/api/entries/${entryId}/progress`;
      if (leaving && navigator.sendBeacon?.(url, new Blob([body], { type: "application/json" }))) return;
      sending = sending.then(() => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true })).catch(() => undefined);
    });
    reporterRef.current = reporter;
    const onLeave = () => reporter.flush(true);
    const onVisibility = () => { if (document.visibilityState === "hidden") reporter.flush(true); };
    window.addEventListener("pagehide", onLeave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      document.removeEventListener("visibilitychange", onVisibility);
      reporter.flush(true);
    };
  }, []);

  const report = useCallback((paragraph: number, options: { now?: boolean; archive?: boolean } = {}) => {
    const playingTrack = trackRef.current;
    if (playingTrack?.kind !== "entry") return;
    reporterRef.current?.update({ entryId: playingTrack.id, paragraph, archive: options.archive });
    if (options.now) reporterRef.current?.flush();
  }, []);

  const clearWord = useCallback(() => {
    markedWord.current = null;
    highlightApi()?.registry.delete(wordHighlight);
  }, []);

  /** The reader's blocks for the track playing, when its article is open. */
  const attachedBlocks = useCallback((): Element[] | null => {
    const reader = readerRef.current;
    const playingTrack = trackRef.current;
    if (!reader || playingTrack?.kind !== "entry" || reader.entryId !== playingTrack.id) return null;
    // The annotator re-renders the article's HTML; find its paragraphs again.
    if (reader.blocks.length && !reader.blocks[0]!.isConnected) {
      reader.blocks = reader.findBlocks();
      setBlocksVersion((version) => version + 1);
    }
    return reader.blocks;
  }, []);

  const highlight = useCallback((index: number | null) => {
    const blocks = attachedBlocks();
    if (!blocks) return;
    blocks.forEach((block, position) => block.classList.toggle("is-reading", position === index));
    const block = index === null ? null : blocks[index];
    if (block) {
      const rect = block.getBoundingClientRect();
      if (rect.top < 90 || rect.bottom > window.innerHeight - 120) block.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
    }
  }, [attachedBlocks]);

  const clearHighlight = useCallback(() => {
    readerRef.current?.blocks.forEach((block) => block.classList.remove("is-reading"));
    clearWord();
  }, [clearWord]);

  /** Stops whatever is speaking; anything started later belongs to a new session. */
  const stopAll = useCallback(() => {
    sessionRef.current += 1;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    audioRef.current?.pause();
    spokenRef.current = null;
    clearWord();
  }, [clearWord]);

  const resetSpeech = useCallback(() => {
    speechRef.current?.dispose();
    speechRef.current = null;
  }, []);

  const naturalFor = useCallback((candidate: Track | null) => {
    if (!candidate || !supported || !naturalAccess.available || !naturalAccess.included) return false;
    return candidate.kind === "artifact" || naturalVoiceSpeaks(candidate.language);
  }, [naturalAccess.available, naturalAccess.included, supported]);

  const setSleep = useCallback((choice: SleepChoice | null) => {
    sleepRef.current?.cancel();
    sleepRef.current = null;
    volumeRef.current = 1;
    if (audioRef.current) audioRef.current.volume = 1;
    setSleepChoice(choice);
    setSleepEndsAt(choice?.kind === "minutes" ? Date.now() + choice.minutes * 60_000 : null);
    if (!choice) return;
    sleepRef.current = new SleepTimer(choice, {
      onVolume: (volume) => {
        volumeRef.current = volume;
        if (audioRef.current) audioRef.current.volume = volume;
      },
      onExpire: () => pauseRef.current(),
    });
  }, []);

  // Declared through refs so the engine's callbacks always call the latest versions.
  const speakFromRef = useRef<(index: number) => void>(() => {});
  const trackEndedRef = useRef<() => void>(() => {});

  const paragraphEnded = useCallback((index: number) => {
    const timer = sleepRef.current;
    if (timer?.stopsAtParagraphEnd() && index + 1 < trackTexts(trackRef.current!).length) {
      timer.finish();
      setSleep(null);
      stopAll();
      currentRef.current = index + 1;
      setCurrent(index + 1);
      setPlaying(false);
      report(index + 1, { now: true });
      return;
    }
    speakFromRef.current(index + 1);
  }, [report, setSleep, stopAll]);

  const speakBrowser = useCallback((index: number, session: number) => {
    const playingTrack = trackRef.current!;
    const texts = trackTexts(playingTrack);
    const parts = utterancesFor(texts[index]!);
    const { voices, browserVoice: voiceName, speed: rate } = settingsRef.current;
    const speakPart = (part: number) => {
      if (session !== sessionRef.current) return;
      if (part >= parts.length) { paragraphEnded(index); return; }
      const utterance = new SpeechSynthesisUtterance(parts[part]);
      const voice = voices.find((item) => item.name === voiceName);
      if (voice) utterance.voice = voice;
      if (playingTrack.kind === "entry" && playingTrack.language) utterance.lang = playingTrack.language;
      utterance.rate = rate;
      utterance.volume = volumeRef.current;
      utterance.onend = () => speakPart(part + 1);
      utterance.onerror = (event) => {
        if (event.error !== "interrupted" && event.error !== "canceled" && session === sessionRef.current) { setError("Your browser stopped reading."); setPlaying(false); }
      };
      window.speechSynthesis.speak(utterance);
    };
    speakPart(0);
  }, [paragraphEnded]);

  const speakNatural = useCallback(async (index: number, session: number) => {
    const audio = audioRef.current;
    const playingTrack = trackRef.current!;
    if (!audio) return;
    speechRef.current ??= new SpeechQueue(
      playingTrack.kind === "entry"
        ? playingTrack.paragraphs.map((text) => ({ text, voice: settingsRef.current.naturalVoice }))
        : playingTrack.turns.map((turn) => ({ text: turn.text, voice: podcastVoices[turn.speaker] })),
      (percent) => setLoading(percent),
      // A Chinese article is read by Kokoro v1.1-zh from the server's plans; its voice is the server's default.
      playingTrack.kind === "entry" && speechLanguageOf(playingTrack.language) === "zh"
        ? new ChineseSpeech(playingTrack.id, settingsRef.current.naturalVoice)
        : undefined,
    );
    const speech = speechRef.current;
    let rendered: RenderedSpeech;
    try {
      setLoading((value) => value ?? 0);
      rendered = await speech.render(index);
    } catch (failure) {
      if (session !== sessionRef.current) return;
      setLoading(null);
      setPlaying(false);
      if (!(failure instanceof DOMException && failure.name === "AbortError")) setError(`The natural voice failed${failure instanceof Error ? `: ${failure.message}` : ""}. Try the browser voice.`);
      return;
    }
    if (session !== sessionRef.current) return;
    setLoading(null);
    // Nothing speakable here (a lone symbol, say): read on.
    if (!rendered.url) { paragraphEnded(index); return; }
    spokenRef.current = { index, speech: rendered };
    audio.src = rendered.url;
    audio.defaultPlaybackRate = settingsRef.current.speed;
    audio.playbackRate = settingsRef.current.speed;
    audio.volume = volumeRef.current;
    try {
      await audio.play();
    } catch {
      if (session === sessionRef.current) setPlaying(false);
      return;
    }
    // Render the next paragraph while this one plays; keep the last one, for Previous, but no others.
    if (index + 1 < speech.length) void speech.render(index + 1).catch(() => undefined);
    speech.keepOnly(index - 1, index + 1);
  }, [paragraphEnded]);

  const speakFrom = useCallback((index: number) => {
    const playingTrack = trackRef.current;
    if (!playingTrack) return;
    stopAll();
    const session = sessionRef.current;
    if (index >= trackTexts(playingTrack).length) { trackEndedRef.current(); return; }
    currentRef.current = index;
    setCurrent(index);
    setPlaying(true);
    setError(null);
    highlight(index);
    report(index);
    if (modeRef.current === "natural" && naturalFor(playingTrack)) void speakNatural(index, session);
    else if (typeof window !== "undefined" && "speechSynthesis" in window) speakBrowser(index, session);
    else { setPlaying(false); setError("Your browser cannot read aloud."); }
  }, [highlight, naturalFor, report, speakBrowser, speakNatural, stopAll]);

  useEffect(() => { speakFromRef.current = speakFrom; }, [speakFrom]);

  const play = useCallback((next: Track, from = 0) => {
    stopAll();
    resetSpeech();
    clearHighlight();
    trackRef.current = next;
    setTrack(next);
    setNotice(modeRef.current === "natural" && next.kind === "entry" && !naturalVoiceSpeaks(next.language)
      ? "This article isn't in English or Chinese, so the browser's voice reads it." : null);
    if (!trackTexts(next).length) { setError("There is nothing to read aloud here."); setPlaying(false); return; }
    // Wait a frame so the bar (and its <audio>) is mounted.
    requestAnimationFrame(() => speakFromRef.current(Math.max(0, Math.min(from, trackTexts(next).length - 1))));
  }, [clearHighlight, resetSpeech, stopAll]);

  const queueChanged = useCallback(() => setQueueVersion((version) => version + 1), []);

  const loadQueue = useCallback(async (): Promise<QueueItemJson[]> => {
    const response = await fetch("/api/listen-queue");
    return response.ok ? ((await response.json()) as { items: QueueItemJson[] }).items : [];
  }, []);

  /** Plays the first playable item from `items[start]` on, saying which were skipped and why. */
  const playItems = useCallback(async (items: QueueItemJson[], start: number) => {
    const skipped: string[] = [];
    for (let index = start; index < items.length; index++) {
      const item = items[index]!;
      const next = await trackForItem(item).catch(() => null);
      if (next && trackTexts(next.track).length) {
        play(next.track, next.from);
        if (skipped.length) setNotice(`Skipped ${skipped.map((title) => `“${title}”`).join(", ")}: it couldn't be loaded, or isn't ready yet.`);
        return true;
      }
      skipped.push(item.entry?.title ?? item.artifact?.title ?? "an item");
    }
    return false;
  }, [play]);

  const playQueue = useCallback(async (itemId?: string) => {
    const items = await loadQueue();
    const start = itemId ? Math.max(0, items.findIndex((item) => item.id === itemId)) : 0;
    if (!(await playItems(items, start))) setNotice("Nothing in the queue can be played yet.");
  }, [loadQueue, playItems]);

  const close = useCallback(() => {
    reporterRef.current?.flush();
    stopAll();
    resetSpeech();
    clearHighlight();
    setSleep(null);
    trackRef.current = null;
    setTrack(null);
    setPlaying(false);
    setLoading(null);
    setError(null);
    setNotice(null);
  }, [clearHighlight, resetSpeech, setSleep, stopAll]);

  /** At the end of a track: record it, then go on to what follows it in the queue. */
  const trackEnded = useCallback(async () => {
    const finished = trackRef.current;
    if (!finished) return;
    setPlaying(false);
    clearHighlight();
    if (finished.kind === "entry") { report(finished.paragraphs.length, { now: true, archive: settingsRef.current.autoArchiveListened }); completed(); }
    const timer = sleepRef.current;
    if (timer?.stopsAtArticleEnd()) {
      timer.finish();
      setSleep(null);
      return;
    }
    const items = await loadQueue();
    const index = items.findIndex((item) => sameTrack(item, finished));
    if (index < 0 || trackRef.current !== finished) return;
    await fetch(`/api/listen-queue/${items[index]!.id}`, { method: "DELETE" }).catch(() => undefined);
    queueChanged();
    if (!(await playItems(items, index + 1)) && trackRef.current === finished) setNotice("That was the end of your queue.");
  }, [clearHighlight, completed, loadQueue, playItems, queueChanged, report, setSleep]);

  useEffect(() => { trackEndedRef.current = () => void trackEnded(); }, [trackEnded]);


  const pause = useCallback(() => {
    const audio = audioRef.current;
    if (modeRef.current === "natural" && audio && spokenRef.current) audio.pause();
    else stopAll();
    setPlaying(false);
    setLoading(null);
    volumeRef.current = 1;
    if (audio) audio.volume = 1;
    if (sleepRef.current && !sleepRef.current.active) { sleepRef.current = null; setSleepChoice(null); setSleepEndsAt(null); }
    report(currentRef.current, { now: true });
  }, [report, stopAll]);

  useEffect(() => { pauseRef.current = pause; }, [pause]);

  const resume = useCallback(() => {
    const audio = audioRef.current;
    if (!trackRef.current) return;
    if (modeRef.current === "natural" && audio && spokenRef.current && spokenRef.current.index === currentRef.current) { void audio.play(); return; }
    speakFromRef.current(currentRef.current);
  }, []);

  const toggle = useCallback(() => {
    if (playing) pause();
    else resume();
  }, [pause, playing, resume]);

  const jump = useCallback((index: number) => {
    const playingTrack = trackRef.current;
    if (!playingTrack) return;
    speakFromRef.current(Math.max(0, Math.min(index, trackTexts(playingTrack).length - 1)));
  }, []);

  const switchMode = useCallback((next: Mode) => {
    if (next === modeRef.current) return;
    const wasPlaying = playing;
    stopAll();
    setPlaying(false);
    setLoading(null);
    modeRef.current = next;
    setMode(next);
    setError(null);
    remember({ mode: next });
    if (wasPlaying) speakFromRef.current(currentRef.current);
  }, [playing, remember, stopAll]);

  const chooseNaturalVoice = useCallback((voice: string) => {
    setNaturalVoice(voice);
    settingsRef.current.naturalVoice = voice;
    remember({ voice });
    const wasPlaying = playing;
    stopAll();
    resetSpeech();
    if (wasPlaying) speakFromRef.current(currentRef.current);
  }, [playing, remember, resetSpeech, stopAll]);

  const chooseBrowserVoice = useCallback((name: string) => {
    setBrowserVoice(name);
    settingsRef.current.browserVoice = name;
    if (playing) requestAnimationFrame(() => speakFromRef.current(currentRef.current));
  }, [playing]);

  const chooseSpeed = useCallback((value: number) => {
    setSpeed(value);
    settingsRef.current.speed = value;
    remember({ speed: value });
    if (audioRef.current) {
      audioRef.current.defaultPlaybackRate = value;
      audioRef.current.playbackRate = value;
    }
  }, [remember]);

  const attachReader = useCallback((entryId: string, findBlocks: () => Element[]) => {
    const attached = { entryId, blocks: findBlocks(), findBlocks };
    readerRef.current = attached;
    setReader(attached);
    if (attachedBlocks()) highlight(currentRef.current);
    return () => {
      attached.blocks.forEach((block) => block.classList.remove("is-reading", "is-readable"));
      if (readerRef.current === attached) {
        readerRef.current = null;
        setReader(null);
      }
    };
  }, [attachedBlocks, highlight]);

  // Clicking a paragraph of the article being read moves the reading there.
  const readerFor = reader && track?.kind === "entry" && reader.entryId === track.id ? reader : null;
  useEffect(() => {
    const blocks = readerFor ? attachedBlocks() : null;
    if (!blocks) return;
    const onClick = (event: MouseEvent) => {
      if (window.getSelection()?.toString()) return;
      const target = (event.target as Element).closest?.(".is-readable");
      const index = target ? blocks.indexOf(target) : -1;
      if (index >= 0 && !(event.target as Element).closest("a")) jump(index);
    };
    blocks.forEach((block) => block.classList.add("is-readable"));
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      blocks.forEach((block) => block.classList.remove("is-readable"));
    };
  }, [attachedBlocks, blocksVersion, jump, readerFor]);

  // The lock screen, notification, and headphone buttons: play, pause, and paragraphs as tracks.
  const trackId = track ? `${track.kind}:${track.id}` : null;
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || !trackId) return;
    const session = navigator.mediaSession;
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => resume()],
      ["pause", () => pause()],
      ["nexttrack", () => jump(currentRef.current + 1)],
      ["previoustrack", () => jump(currentRef.current - 1)],
      ["stop", () => close()],
    ];
    for (const [action, handler] of handlers) {
      try { session.setActionHandler(action, handler); } catch { /* Not supported by this browser. */ }
    }
    return () => {
      for (const [action] of handlers) {
        try { session.setActionHandler(action, null); } catch { /* Not supported by this browser. */ }
      }
    };
  }, [close, jump, pause, resume, trackId]);

  // The title and artwork change with the track only, so pausing doesn't make the system fetch the artwork again.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    if (!track) { session.metadata = null; return; }
    if (typeof MediaMetadata !== "undefined") {
      session.metadata = new MediaMetadata({
        title: track.title,
        artist: track.kind === "entry" ? track.domain ?? "Wallaby" : "Audio overview",
        album: "Wallaby",
        // A stored cover as its small thumbnail: the lock screen shows it a few hundred pixels wide.
        artwork: track.kind === "entry" && track.image ? [{ src: /^\/media\/[\w-]+$/.test(track.image) ? `${track.image}?w=320` : track.image }] : [{ src: "/icon.png", sizes: "512x512", type: "image/png" }],
      });
    }
  }, [track]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    navigator.mediaSession.playbackState = !track ? "none" : playing ? "playing" : "paused";
  }, [playing, track]);

  useEffect(() => () => { stopAll(); resetSpeech(); }, [resetSpeech, stopAll]);

  function markSpokenWord(audio: HTMLAudioElement) {
    // Nobody sees the page: no work at all until it is shown again.
    if (document.visibilityState === "hidden") return;
    const spoken = spokenRef.current;
    const api = highlightApi();
    const block = spoken ? attachedBlocks()?.[spoken.index] : null;
    if (!spoken || !api || !block) return;
    const ms = audio.currentTime * 1_000;
    const word = spoken.speech.words.find((item) => ms >= item.startMs && ms < item.endMs);
    if (!word || (word === markedWord.current && block === markedBlock.current)) return;
    markedWord.current = word;
    markedBlock.current = block;
    const range = rangeForTextOffsets(block, word.textStart, word.textEnd);
    if (range) api.registry.set(wordHighlight, new api.Highlight(range));
  }

  function onEnded() {
    const spoken = spokenRef.current;
    clearWord();
    if (spoken) paragraphEnded(spoken.index);
  }

  const speaksLanguage = track?.kind !== "entry" || naturalVoiceSpeaks(track.language);
  const naturalBlocked = !naturalAccess.available || !naturalAccess.included || !speaksLanguage || !supported;
  const naturalReason = !supported ? "This browser cannot run the natural voice"
    : !speaksLanguage ? "The natural voice reads English articles"
      : !naturalAccess.available ? "The natural voice is not installed on this server"
        : !naturalAccess.included ? `The natural voice comes with Wallaby ${naturalAccess.planName}` : "A neural voice that runs on this device";

  // What screen readers hear: state changes only (started, paused, resumed, stopped, voice switched,
  // the natural voice preparing), never each paragraph or word.
  const [announcement, setAnnouncement] = useState("");
  const spokenMode = mode === "natural" && !naturalBlocked ? "natural" : "browser";
  const heard = useRef<{ track: string | null; started: boolean; playing: boolean; mode: string; preparing: boolean }>({ track: null, started: false, playing: false, mode: spokenMode, preparing: false });
  useEffect(() => {
    const before = heard.current;
    const key = track ? `${track.kind}:${track.id}` : null;
    const sameTrack = before.track === key;
    const started = sameTrack && before.started;
    const preparing = spokenMode === "natural" && loading !== null;
    const voice = spokenMode === "natural" ? "the natural voice" : "the browser voice";
    let message: string | null = null;
    if (!key && before.track) message = "Stopped reading aloud.";
    else if (key && preparing && !(sameTrack && before.preparing)) message = "Preparing the natural voice. Reading starts when it is ready.";
    else if (key && sameTrack && spokenMode !== before.mode) message = `Switched to ${voice}.`;
    else if (key && playing && !(sameTrack && before.playing)) message = started ? "Reading resumed." : `Reading aloud with ${voice}.`;
    else if (key && !playing && sameTrack && before.playing) message = "Reading paused.";
    heard.current = { track: key, started: started || playing, playing, mode: spokenMode, preparing };
    if (message) setAnnouncement(message);
  }, [loading, playing, spokenMode, track]);

  const value = useMemo<ListeningContext>(() => ({
    track, current, total: track ? trackTexts(track).length : 0, playing, loading, error, notice,
    mode: mode === "natural" && !naturalBlocked ? "natural" : "browser",
    speed, naturalVoice, browserVoices, browserVoice, naturalAccess, naturalBlocked, naturalReason, sleep, sleepEndsAt, queueVersion,
    play, playQueue, toggle, jump, close, switchMode, chooseNaturalVoice, chooseBrowserVoice, chooseSpeed, setSleep, attachReader, queueChanged,
  }), [attachReader, browserVoice, browserVoices, chooseBrowserVoice, chooseNaturalVoice, chooseSpeed, close, current, error, jump, loading, mode, naturalAccess, naturalBlocked, naturalReason, naturalVoice, notice, play, playQueue, playing, queueChanged, queueVersion, setSleep, sleep, sleepEndsAt, speed, switchMode, toggle, track]);

  return (
    <Context.Provider value={value}>
      <QueueChangedContext.Provider value={queueChanged}>{children}</QueueChangedContext.Provider>
      <p className="visually-hidden" role="status" aria-live="polite">{announcement}</p>
      <audio
        ref={audioRef}
        className="listen-audio"
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={(event) => { if (!event.currentTarget.ended) setPlaying(false); }}
        onEnded={onEnded}
        onTimeUpdate={(event) => markSpokenWord(event.currentTarget)}
        hidden
      />
    </Context.Provider>
  );
}
