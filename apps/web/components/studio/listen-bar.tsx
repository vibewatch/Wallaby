"use client";

import { Headphones, Loader2, Pause, Play, SkipBack, SkipForward, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import type { FeatureAccess } from "@/components/studio/upgrade-note";
import { blockText, rangeForTextOffsets, readableBlocks } from "@/lib/ai/blocks";
import { isOnDeviceTtsSupported } from "@/lib/ondevice-tts/client";
import { SpeechQueue, type RenderedSpeech } from "@/lib/ondevice-tts/queue";
import { DEFAULT_PARADEE_VOICE, PARADEE_ENGLISH_VOICES, PARADEE_VOICE_LABELS, isParadeeEnglishVoice } from "@/lib/ondevice-tts/voices";
import { useListenMetrics } from "@/components/studio/use-listen-metrics";

type Mode = "browser" | "natural";
type Preference = { mode: Mode; voice: string; speed: number };

const speeds = [0.8, 1, 1.15, 1.3, 1.5];
const preferenceKey = "wallaby:listen";
/** The CSS Custom Highlight the spoken word is drawn with (see studio.css). */
const wordHighlight = "wallaby-spoken-word";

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

function articleBlocks(): Element[] {
  const root = document.querySelector(".reader-article .article-content");
  return root ? readableBlocks(root) : [];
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

/** The natural voice speaks English; articles in other languages use the browser's voices. */
export function naturalVoiceSpeaks(language: string | null): boolean {
  return !language || language.toLowerCase().startsWith("en");
}

/**
 * Listening with read-along. Everyone has the browser's own voices; with Wallaby Plus, a natural
 * neural voice (Paradee-8M) runs on the reader's own device, so the article never leaves it. The
 * paragraph being read is highlighted and kept in view, the natural voice also marks each word as
 * it is spoken, and clicking a paragraph jumps there.
 */
export function ListenBar({ entryId, language, naturalAccess }: { entryId: string; language: string | null; naturalAccess: FeatureAccess }) {
  const [active, setActive] = useState(false);
  const [mode, setMode] = useState<Mode>("browser");
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [total, setTotal] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceName, setVoiceName] = useState("");
  const [naturalVoice, setNaturalVoice] = useState<string>(DEFAULT_PARADEE_VOICE);
  const [loading, setLoading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [supported, setSupported] = useState(true);
  /** What screen readers hear: state changes only (started, paused, finished), never each word or paragraph. */
  const [announcement, setAnnouncement] = useState("");
  const audioRef = useRef<HTMLAudioElement>(null);
  const blocksRef = useRef<Element[]>([]);
  const sessionRef = useRef(0);
  const queueRef = useRef<SpeechQueue | null>(null);
  const spokenRef = useRef<{ index: number; speech: RenderedSpeech } | null>(null);
  // The natural voice pauses its audio element without leaving the playing state.
  const { completed } = useListenMetrics(entryId, playing, () => Boolean(spokenRef.current && audioRef.current?.paused));

  const speaksLanguage = naturalVoiceSpeaks(language);
  const naturalBlocked = !naturalAccess.available || !naturalAccess.included || !speaksLanguage || !supported;
  const naturalReason = !supported ? "This browser cannot run the natural voice"
    : !speaksLanguage ? "The natural voice reads English articles"
      : !naturalAccess.available ? "The natural voice is not installed on this server"
        : !naturalAccess.included ? `The natural voice comes with Wallaby ${naturalAccess.planName}` : "A neural voice that runs on this device";

  // Saved choices live in this browser only.
  useEffect(() => {
    const preference = readPreference();
    /* eslint-disable react-hooks/set-state-in-effect -- localStorage and feature checks exist only after hydration */
    setSupported(isOnDeviceTtsSupported());
    setNaturalVoice(preference.voice);
    setSpeed(preference.speed);
    setMode(preference.mode);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const remember = useCallback((change: Partial<Preference>) => {
    try {
      localStorage.setItem(preferenceKey, JSON.stringify({ ...readPreference(), ...change }));
    } catch {
      // Storage is unavailable; the choice lasts for this page.
    }
  }, []);

  const clearWord = useCallback(() => highlightApi()?.registry.delete(wordHighlight), []);

  const highlight = useCallback((index: number) => {
    blocksRef.current.forEach((block, position) => block.classList.toggle("is-reading", position === index));
    const block = blocksRef.current[index];
    if (block) {
      const rect = block.getBoundingClientRect();
      if (rect.top < 90 || rect.bottom > window.innerHeight - 120) block.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  const clearHighlight = useCallback(() => {
    blocksRef.current.forEach((block) => block.classList.remove("is-reading"));
    clearWord();
  }, [clearWord]);

  // Browser voices load asynchronously in most browsers.
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const load = () => {
      const all = window.speechSynthesis.getVoices();
      const prefix = (language ?? document.documentElement.lang ?? "en").slice(0, 2).toLowerCase();
      const matching = all.filter((voice) => voice.lang.toLowerCase().startsWith(prefix));
      setVoices(matching.length ? matching : all);
    };
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, [language]);

  /** Stops whatever is speaking; anything started later belongs to a new session. */
  const stopAll = useCallback(() => {
    sessionRef.current += 1;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    audioRef.current?.pause();
    spokenRef.current = null;
    clearWord();
  }, [clearWord]);

  const speakBrowserFrom = useCallback((index: number) => {
    stopAll();
    const session = sessionRef.current;
    const blocks = blocksRef.current;
    const speakBlock = (position: number) => {
      if (session !== sessionRef.current) return;
      if (position >= blocks.length) { setPlaying(false); clearHighlight(); setAnnouncement("Finished reading the article."); completed(); return; }
      setCurrent(position);
      highlight(position);
      const parts = utterancesFor(blockText(blocks[position]));
      const speakPart = (part: number) => {
        if (session !== sessionRef.current) return;
        if (part >= parts.length) { speakBlock(position + 1); return; }
        const utterance = new SpeechSynthesisUtterance(parts[part]);
        const voice = voices.find((item) => item.name === voiceName);
        if (voice) utterance.voice = voice;
        if (language) utterance.lang = language;
        utterance.rate = speed;
        utterance.onend = () => speakPart(part + 1);
        utterance.onerror = (event) => { if (event.error !== "interrupted" && event.error !== "canceled") { setError("Your browser stopped reading."); setAnnouncement(""); setPlaying(false); } };
        window.speechSynthesis.speak(utterance);
      };
      speakPart(0);
    };
    setPlaying(true);
    speakBlock(index);
  }, [clearHighlight, completed, highlight, language, speed, stopAll, voiceName, voices]);

  const resetQueue = useCallback(() => {
    queueRef.current?.dispose();
    queueRef.current = null;
  }, []);

  const speakNaturalFrom = useCallback(async (index: number, voice = naturalVoice) => {
    stopAll();
    const session = sessionRef.current;
    const audio = audioRef.current;
    if (!audio) return;
    if (!queueRef.current) setAnnouncement("Preparing the natural voice. Reading starts when it is ready.");
    queueRef.current ??= new SpeechQueue(blocksRef.current.map((block) => ({ text: blockText(block), voice })), (percent) => setLoading(percent));
    const queue = queueRef.current;
    setPlaying(true);
    setError(null);
    for (let position = index; position < queue.length; position++) {
      setCurrent(position);
      highlight(position);
      let speech: RenderedSpeech;
      try {
        setLoading((value) => value ?? 0);
        speech = await queue.render(position);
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
      if (!speech.url) continue;
      spokenRef.current = { index: position, speech };
      audio.src = speech.url;
      audio.defaultPlaybackRate = speed;
      audio.playbackRate = speed;
      try {
        await audio.play();
      } catch {
        if (session === sessionRef.current) setPlaying(false);
        return;
      }
      // Render the next paragraph while this one plays.
      if (position + 1 < queue.length) void queue.render(position + 1).catch(() => undefined);
      return;
    }
    setPlaying(false);
    clearHighlight();
    setAnnouncement("Finished reading the article.");
    completed();
  }, [clearHighlight, completed, highlight, naturalVoice, speed, stopAll]);

  const jump = useCallback((index: number) => {
    const target = Math.max(0, Math.min(index, blocksRef.current.length - 1));
    setCurrent(target);
    highlight(target);
    if (mode === "natural") void speakNaturalFrom(target);
    else speakBrowserFrom(target);
  }, [highlight, mode, speakBrowserFrom, speakNaturalFrom]);

  // Clicking a paragraph while listening moves the reading there.
  useEffect(() => {
    if (!active) return;
    const blocks = blocksRef.current;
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
      blocks.forEach((block) => block.classList.remove("is-readable", "is-reading"));
    };
  }, [active, jump]);

  useEffect(() => () => { stopAll(); resetQueue(); }, [resetQueue, stopAll]);

  function start() {
    blocksRef.current = articleBlocks();
    setTotal(blocksRef.current.length);
    setActive(true);
    setError(null);
    if (!blocksRef.current.length) { setError("There is nothing to read aloud here."); return; }
    // Wait a frame so the bar (and its <audio>) is mounted.
    requestAnimationFrame(() => {
      if (mode === "natural" && !naturalBlocked) { setAnnouncement("Reading aloud with the natural voice."); void speakNaturalFrom(current); }
      else if ("speechSynthesis" in window) { setMode("browser"); setAnnouncement("Reading aloud with the browser voice."); speakBrowserFrom(current); }
      else setError("Your browser cannot read aloud.");
    });
  }

  function toggle() {
    const audio = audioRef.current;
    if (mode === "natural" && audio && spokenRef.current) {
      setAnnouncement(audio.paused ? "Reading resumed." : "Reading paused.");
      if (audio.paused) void audio.play(); else audio.pause();
      return;
    }
    if (playing) { stopAll(); setPlaying(false); setLoading(null); setAnnouncement("Reading paused."); return; }
    setAnnouncement("Reading resumed.");
    if (mode === "natural") void speakNaturalFrom(current);
    else speakBrowserFrom(current);
  }

  function close() {
    stopAll();
    resetQueue();
    setPlaying(false);
    setLoading(null);
    setActive(false);
    clearHighlight();
    setAnnouncement("Stopped reading aloud.");
  }

  function switchMode(next: Mode) {
    if (next === mode) return;
    const wasPlaying = playing;
    stopAll();
    setPlaying(false);
    setLoading(null);
    setMode(next);
    setError(null);
    setAnnouncement(next === "natural" ? "Switched to the natural voice." : "Switched to the browser voice.");
    remember({ mode: next });
    if (!wasPlaying) return;
    if (next === "natural") void speakNaturalFrom(current);
    else speakBrowserFrom(current);
  }

  function chooseNaturalVoice(voice: string) {
    setNaturalVoice(voice);
    remember({ voice });
    const wasPlaying = playing;
    stopAll();
    resetQueue();
    if (wasPlaying) void speakNaturalFrom(current, voice);
  }

  function chooseSpeed(value: number) {
    setSpeed(value);
    remember({ speed: value });
    if (audioRef.current) {
      audioRef.current.defaultPlaybackRate = value;
      audioRef.current.playbackRate = value;
    }
  }

  function markSpokenWord(audio: HTMLAudioElement) {
    const spoken = spokenRef.current;
    const api = highlightApi();
    const block = spoken ? blocksRef.current[spoken.index] : null;
    if (!spoken || !api || !block) return;
    const ms = audio.currentTime * 1_000;
    const word = spoken.speech.words.find((item) => ms >= item.startMs && ms < item.endMs);
    const range = word ? rangeForTextOffsets(block, word.textStart, word.textEnd) : null;
    if (range) api.registry.set(wordHighlight, new api.Highlight(range));
  }

  function onEnded() {
    const spoken = spokenRef.current;
    clearWord();
    if (spoken) void speakNaturalFrom(spoken.index + 1);
  }

  // One polite status region, mounted whether or not the bar is open, so every change is heard.
  const announcer = <span className="visually-hidden" role="status" aria-live="polite">{announcement}</span>;
  if (!active) {
    return <><button type="button" className="listen-button" onClick={start}><Headphones size={15} /> Listen</button>{announcer}</>;
  }

  const status = mode !== "natural" ? ""
    : loading !== null ? (loading > 0 && loading < 100 ? `Downloading the voice (one time)… ${Math.round(loading)}%` : "Preparing the voice…")
      : total ? `Paragraph ${current + 1} of ${total}` : "";
  return (
    <>
      {announcer}
      <button type="button" className="listen-button active" onClick={close}><Headphones size={15} /> Listening</button>
      <div className="listen-bar" role="region" aria-label="Read aloud">
        <div className="listen-controls">
          <button type="button" onClick={() => jump(current - 1)} aria-label="Previous paragraph"><SkipBack size={16} /></button>
          <button type="button" className="listen-play" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
            {mode === "natural" && loading !== null ? <Loader2 size={18} className="spin" /> : playing ? <Pause size={18} /> : <Play size={18} />}
          </button>
          <button type="button" onClick={() => jump(current + 1)} aria-label="Next paragraph"><SkipForward size={16} /></button>
        </div>
        <div className="listen-meta">
          <div className="listen-modes" role="radiogroup" aria-label="Voice">
            <button type="button" role="radio" aria-checked={mode === "browser"} className={mode === "browser" ? "active" : ""} onClick={() => switchMode("browser")}>Browser voice</button>
            <button type="button" role="radio" aria-checked={mode === "natural"} className={mode === "natural" ? "active" : ""} disabled={naturalBlocked} onClick={() => switchMode("natural")} title={naturalReason}>
              <Sparkles size={12} /> Natural voice
            </button>
          </div>
          <div className="listen-options">
            {mode === "browser" && voices.length > 1 ? (
              <select value={voiceName} onChange={(event) => { setVoiceName(event.target.value); if (playing) requestAnimationFrame(() => speakBrowserFrom(current)); }} aria-label="Browser voice">
                <option value="">Default voice</option>
                {voices.map((voice) => <option key={voice.name} value={voice.name}>{voice.name}</option>)}
              </select>
            ) : null}
            {mode === "natural" ? (
              <select value={naturalVoice} onChange={(event) => chooseNaturalVoice(event.target.value)} aria-label="Natural voice">
                {PARADEE_ENGLISH_VOICES.map((voice) => <option key={voice} value={voice}>{PARADEE_VOICE_LABELS[voice]}</option>)}
              </select>
            ) : null}
            <select value={speed} onChange={(event) => chooseSpeed(Number(event.target.value))} aria-label="Speed">
              {speeds.map((value) => <option key={value} value={value}>{value}×</option>)}
            </select>
          </div>
          {status ? <p className="listen-status">{status}</p> : null}
          {mode === "browser" && naturalAccess.available && !naturalAccess.included && speaksLanguage ? <p className="listen-status"><Link href="/entries/plans">A natural voice</Link> comes with Wallaby {naturalAccess.planName}.</p> : null}
          {error ? <p className="studio-error" role="alert">{error}</p> : null}
        </div>
        <button type="button" className="listen-close" onClick={close} aria-label="Stop listening"><X size={16} /></button>
        <audio
          ref={audioRef}
          preload="auto"
          onPlay={() => setPlaying(true)}
          onPause={(event) => { if (!event.currentTarget.ended) setPlaying(false); }}
          onEnded={onEnded}
          onTimeUpdate={(event) => markSpokenWord(event.currentTarget)}
          hidden
        />
      </div>
    </>
  );
}
