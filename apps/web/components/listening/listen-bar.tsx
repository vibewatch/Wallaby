"use client";

import { Loader2, Moon, Pause, Play, SkipBack, SkipForward, Sparkles, X } from "lucide-react";
import Link from "@/components/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { speeds, useListening } from "@/components/listening/listening-provider";
import { sleepMinutes, type SleepChoice } from "@/lib/listening/sleep-timer";
import { PARADEE_ENGLISH_VOICES, PARADEE_VOICE_LABELS } from "@/lib/ondevice-tts/voices";

function sleepValue(choice: SleepChoice | null): string {
  if (!choice) return "";
  return choice.kind === "minutes" ? String(choice.minutes) : choice.kind;
}

function parseSleep(value: string): SleepChoice | null {
  if (value === "paragraph" || value === "article") return { kind: value };
  const minutes = Number(value);
  return minutes > 0 ? { kind: "minutes", minutes } : null;
}

function countdown(ms: number): string {
  const seconds = Math.ceil(ms / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The time left on a timed sleep stop. It ticks here rather than in the shared listening state, so
 * only this text redraws each second, and not at all while the page is hidden.
 */
function SleepCountdown({ endsAt }: { endsAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    const tick = () => setNow(Date.now());
    const run = () => {
      clearInterval(interval);
      interval = document.visibilityState === "hidden" ? undefined : setInterval(tick, 1_000);
    };
    const sync = () => {
      if (document.visibilityState !== "hidden") tick();
      run();
    };
    run();
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [endsAt]);
  return <> · Stops in {countdown(Math.max(0, endsAt - now))}</>;
}

/**
 * The player's controls. On the article being read it sits under the text; anywhere else in the
 * library it is a mini player with the title, so listening carries on while browsing.
 */
export function ListenBar() {
  const listening = useListening();
  const pathname = usePathname();
  const { track } = listening;
  if (!track) return null;

  const onArticle = track.kind === "entry" && pathname === `/entries/${track.id}`;
  const { mode, loading, total, current } = listening;
  const status = mode === "natural" && loading !== null
    ? (loading > 0 && loading < 100 ? `Downloading the voice (one time)… ${Math.round(loading)}%` : "Preparing the voice…")
    : total ? `${track.kind === "entry" ? "Paragraph" : "Turn"} ${Math.min(current + 1, total)} of ${total}` : "";
  const sleepNote = listening.sleep?.kind === "minutes" && listening.sleepEndsAt !== null ? <SleepCountdown endsAt={listening.sleepEndsAt} />
    : listening.sleep?.kind === "paragraph" ? " · Stops after this paragraph"
      : listening.sleep?.kind === "article" ? " · Stops at the end" : "";
  const { naturalAccess } = listening;

  return (
    <div className={`listen-bar${onArticle ? "" : " mini"}`} role="region" aria-label="Read aloud">
      <div className="listen-controls">
        <button type="button" onClick={() => listening.jump(current - 1)} aria-label="Previous paragraph"><SkipBack size={16} /></button>
        <button type="button" className="listen-play" onClick={listening.toggle} aria-label={listening.playing ? "Pause" : "Play"}>
          {mode === "natural" && loading !== null ? <Loader2 size={18} className="spin" /> : listening.playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <button type="button" onClick={() => listening.jump(current + 1)} aria-label="Next paragraph"><SkipForward size={16} /></button>
      </div>
      <div className="listen-meta">
        {!onArticle ? (
          <p className="listen-title">
            {track.kind === "entry" ? <Link href={`/entries/${track.id}`}>{track.title}</Link> : <span>{track.title}</span>}
          </p>
        ) : null}
        <div className="listen-modes" role="radiogroup" aria-label="Voice">
          <button type="button" role="radio" aria-checked={mode === "browser"} className={mode === "browser" ? "active" : ""} onClick={() => listening.switchMode("browser")}>Browser voice</button>
          <button type="button" role="radio" aria-checked={mode === "natural"} className={mode === "natural" ? "active" : ""} disabled={listening.naturalBlocked} onClick={() => listening.switchMode("natural")} title={listening.naturalReason}>
            <Sparkles size={12} /> Natural voice
          </button>
        </div>
        <div className="listen-options">
          {mode === "browser" && listening.browserVoices.length > 1 ? (
            <select value={listening.browserVoice} onChange={(event) => listening.chooseBrowserVoice(event.target.value)} aria-label="Browser voice">
              <option value="">Default voice</option>
              {listening.browserVoices.map((voice) => <option key={voice.name} value={voice.name}>{voice.name}</option>)}
            </select>
          ) : null}
          {mode === "natural" && track.kind === "entry" ? (
            <select value={listening.naturalVoice} onChange={(event) => listening.chooseNaturalVoice(event.target.value)} aria-label="Natural voice">
              {PARADEE_ENGLISH_VOICES.map((voice) => <option key={voice} value={voice}>{PARADEE_VOICE_LABELS[voice]}</option>)}
            </select>
          ) : null}
          <select value={listening.speed} onChange={(event) => listening.chooseSpeed(Number(event.target.value))} aria-label="Speed">
            {speeds.map((value) => <option key={value} value={value}>{value}×</option>)}
          </select>
          <label className="listen-sleep">
            <Moon size={12} aria-hidden="true" />
            <select value={sleepValue(listening.sleep)} onChange={(event) => listening.setSleep(parseSleep(event.target.value))} aria-label="Sleep timer">
              <option value="">No sleep timer</option>
              {sleepMinutes.map((minutes) => <option key={minutes} value={minutes}>Stop in {minutes} minutes</option>)}
              <option value="paragraph">Stop after this paragraph</option>
              <option value="article">Stop at the end of the article</option>
            </select>
          </label>
        </div>
        {status ? <p className="listen-status">{status}{sleepNote}</p> : null}
        {mode === "browser" && naturalAccess.available && !naturalAccess.included && !listening.naturalBlocked ? <p className="listen-status"><Link href="/entries/plans">A natural voice</Link> comes with Wallaby {naturalAccess.planName}.</p> : null}
        {listening.notice ? <p className="listen-status listen-notice" role="status">{listening.notice}</p> : null}
        {listening.error ? <p className="studio-error" role="alert">{listening.error}</p> : null}
        {total ? <div className="listen-progress" aria-hidden="true"><span style={{ transform: `scaleX(${Math.min(1, (current + 1) / total)})` }} /></div> : null}
      </div>
      <button type="button" className="listen-close" onClick={listening.close} aria-label="Stop listening"><X size={16} /></button>
    </div>
  );
}
