"use client";

import { Headphones, Loader2, Pause, Play, SkipBack, SkipForward, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ArtifactData } from "@/components/studio/artifact-view";
import type { FeatureAccess } from "@/components/studio/upgrade-note";
import { blockText, readableBlocks } from "@/lib/ai/blocks";

type Timeline = { index: number; startMs: number; endMs: number }[];
type Mode = "browser" | "natural";

const speeds = [0.8, 1, 1.15, 1.3, 1.5];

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

/**
 * Listening with read-along: the browser's own voices for everyone, or a natural neural narration
 * for subscribers. The paragraph being read is highlighted and kept in view; clicking a paragraph
 * jumps there.
 */
export function ListenBar({ entryId, language, narration: initialNarration, naturalAccess, narrationCredits }: { entryId: string; language: string | null; narration: ArtifactData | null; naturalAccess: FeatureAccess; narrationCredits: number }) {
  const [active, setActive] = useState(false);
  const [mode, setMode] = useState<Mode>(initialNarration?.status === "ready" ? "natural" : "browser");
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceName, setVoiceName] = useState<string>("");
  const [narration, setNarration] = useState(initialNarration);
  const [error, setError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const blocksRef = useRef<Element[]>([]);
  const sessionRef = useRef(0);
  const naturalReady = narration?.status === "ready" && Boolean(narration.mediaUrl);
  const naturalWorking = narration?.status === "queued" || narration?.status === "running";
  const timeline = useMemo(() => (narration?.content as { timeline?: Timeline } | null)?.timeline ?? [], [narration]);

  const highlight = useCallback((index: number) => {
    blocksRef.current.forEach((block, position) => block.classList.toggle("is-reading", position === index));
    const block = blocksRef.current[index];
    if (block) {
      const rect = block.getBoundingClientRect();
      if (rect.top < 90 || rect.bottom > window.innerHeight - 120) block.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  const clearHighlight = useCallback(() => blocksRef.current.forEach((block) => block.classList.remove("is-reading")), []);

  // Voices load asynchronously in most browsers.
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

  const stopBrowser = useCallback(() => {
    sessionRef.current += 1;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  const speakFrom = useCallback((index: number) => {
    stopBrowser();
    const session = sessionRef.current;
    const blocks = blocksRef.current;
    const speakBlock = (position: number) => {
      if (session !== sessionRef.current) return;
      if (position >= blocks.length) { setPlaying(false); clearHighlight(); return; }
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
        utterance.onerror = (event) => { if (event.error !== "interrupted" && event.error !== "canceled") { setError("Your browser stopped reading."); setPlaying(false); } };
        window.speechSynthesis.speak(utterance);
      };
      speakPart(0);
    };
    setPlaying(true);
    speakBlock(index);
  }, [clearHighlight, highlight, language, speed, stopBrowser, voiceName, voices]);

  const seekNatural = useCallback((index: number) => {
    const audio = audioRef.current;
    const segment = timeline.find((item) => item.index === index);
    if (!audio || !segment) return;
    audio.currentTime = segment.startMs / 1_000;
    void audio.play();
  }, [timeline]);

  const jump = useCallback((index: number) => {
    const target = Math.max(0, Math.min(index, blocksRef.current.length - 1));
    setCurrent(target);
    highlight(target);
    if (mode === "natural") seekNatural(target);
    else speakFrom(target);
  }, [highlight, mode, seekNatural, speakFrom]);

  // Clicking a paragraph while listening moves the reading there.
  useEffect(() => {
    if (!active) return;
    blocksRef.current = articleBlocks();
    const onClick = (event: MouseEvent) => {
      if (window.getSelection()?.toString()) return;
      const target = (event.target as Element).closest?.(".is-readable");
      const index = target ? blocksRef.current.indexOf(target) : -1;
      if (index >= 0 && !(event.target as Element).closest("a")) jump(index);
    };
    blocksRef.current.forEach((block) => block.classList.add("is-readable"));
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      blocksRef.current.forEach((block) => block.classList.remove("is-readable", "is-reading"));
    };
  }, [active, jump]);

  useEffect(() => () => stopBrowser(), [stopBrowser]);

  // A narration being made is checked until it is ready.
  useEffect(() => {
    if (!naturalWorking || !narration) return;
    const timer = setInterval(async () => {
      const response = await fetch(`/api/ai/artifacts/${narration.id}`).catch(() => null);
      if (!response?.ok) return;
      const update = await response.json() as ArtifactData;
      setNarration(update);
      if (update.status === "failed") setError(update.error ?? "The narration could not be made");
    }, 3_000);
    return () => clearInterval(timer);
  }, [narration, naturalWorking]);

  function start() {
    setActive(true);
    setError(null);
    requestAnimationFrame(() => {
      blocksRef.current = articleBlocks();
      if (!blocksRef.current.length) { setError("There is nothing to read aloud here."); return; }
      if (mode === "natural" && naturalReady) void audioRef.current?.play();
      else if ("speechSynthesis" in window) speakFrom(current);
      else setError("Your browser cannot read aloud. Try natural voices instead.");
    });
  }

  function toggle() {
    if (mode === "natural") {
      const audio = audioRef.current;
      if (!audio) return;
      if (audio.paused) void audio.play(); else audio.pause();
      return;
    }
    if (playing) { stopBrowser(); setPlaying(false); }
    else speakFrom(current);
  }

  function close() {
    stopBrowser();
    audioRef.current?.pause();
    setPlaying(false);
    setActive(false);
    clearHighlight();
  }

  async function switchMode(next: Mode) {
    if (next === mode) return;
    stopBrowser();
    audioRef.current?.pause();
    setPlaying(false);
    setMode(next);
    setError(null);
    if (next === "natural" && !naturalReady && !naturalWorking) {
      const response = await fetch("/api/ai/artifacts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "narration", entryId }) });
      const body = await response.json().catch(() => null) as (ArtifactData & { error?: { message?: string } }) | null;
      if (!response.ok || !body?.id) { setError(body?.error?.message ?? "The narration could not be started"); setMode("browser"); return; }
      setNarration(body);
    }
  }

  if (!active) {
    return <button type="button" className="listen-button" onClick={start}><Headphones size={15} /> Listen</button>;
  }

  const naturalBlocked = !naturalAccess.available || !naturalAccess.included;
  return (
    <>
      <button type="button" className="listen-button active" onClick={close}><Headphones size={15} /> Listening</button>
      <div className="listen-bar" role="region" aria-label="Read aloud">
        <div className="listen-controls">
          <button type="button" onClick={() => jump(current - 1)} aria-label="Previous paragraph"><SkipBack size={16} /></button>
          <button type="button" className="listen-play" onClick={toggle} disabled={mode === "natural" && !naturalReady} aria-label={playing ? "Pause" : "Play"}>
            {mode === "natural" && naturalWorking ? <Loader2 size={18} className="spin" /> : playing ? <Pause size={18} /> : <Play size={18} />}
          </button>
          <button type="button" onClick={() => jump(current + 1)} aria-label="Next paragraph"><SkipForward size={16} /></button>
        </div>
        <div className="listen-meta">
          <div className="listen-modes" role="radiogroup" aria-label="Voice">
            <button type="button" role="radio" aria-checked={mode === "browser"} className={mode === "browser" ? "active" : ""} onClick={() => void switchMode("browser")}>Browser voice</button>
            <button type="button" role="radio" aria-checked={mode === "natural"} className={mode === "natural" ? "active" : ""} disabled={naturalBlocked} onClick={() => void switchMode("natural")} title={naturalBlocked ? "Natural voices come with Wallaby Plus" : `Natural voice${naturalReady ? "" : ` · ${narrationCredits} credits`}`}>
              <Sparkles size={12} /> Natural voice
            </button>
          </div>
          {mode === "browser" ? (
            <div className="listen-options">
              {voices.length > 1 ? (
                <select value={voiceName} onChange={(event) => { setVoiceName(event.target.value); if (playing) requestAnimationFrame(() => speakFrom(current)); }} aria-label="Browser voice">
                  <option value="">Default voice</option>
                  {voices.map((voice) => <option key={voice.name} value={voice.name}>{voice.name}</option>)}
                </select>
              ) : null}
              <select value={speed} onChange={(event) => { setSpeed(Number(event.target.value)); }} aria-label="Speed">
                {speeds.map((value) => <option key={value} value={value}>{value}×</option>)}
              </select>
            </div>
          ) : (
            <p className="listen-status">{naturalWorking ? "Recording the narration… it starts when ready." : naturalReady ? `Paragraph ${current + 1} of ${timeline.length}` : ""}</p>
          )}
          {naturalBlocked && mode === "browser" ? <p className="listen-status"><Link href="/entries/plans">Natural voices</Link> come with Wallaby Plus.</p> : null}
          {error ? <p className="studio-error" role="alert">{error}</p> : null}
        </div>
        <button type="button" className="listen-close" onClick={close} aria-label="Stop listening"><X size={16} /></button>
        {naturalReady ? (
          <audio
            ref={audioRef}
            src={narration!.mediaUrl!}
            preload="metadata"
            autoPlay={mode === "natural"}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => { setPlaying(false); clearHighlight(); }}
            onRateChange={(event) => setSpeed(event.currentTarget.playbackRate)}
            onTimeUpdate={(event) => {
              const ms = event.currentTarget.currentTime * 1_000;
              const segment = timeline.find((item) => ms >= item.startMs && ms < item.endMs);
              if (segment && segment.index !== current) { setCurrent(segment.index); highlight(segment.index); }
            }}
            hidden
          />
        ) : null}
      </div>
    </>
  );
}
