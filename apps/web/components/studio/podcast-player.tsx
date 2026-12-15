"use client";

import { Download, Loader2, Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { scrollBehavior } from "@/lib/motion";
import { isOnDeviceTtsSupported } from "@/lib/ondevice-tts/client";
import { SpeechQueue } from "@/lib/ondevice-tts/queue";

type Segment = { speaker: "host" | "guest"; text: string };

/** One American and one British voice keep the two hosts easy to tell apart. */
export const podcastVoices: Record<Segment["speaker"], string> = { host: "af_heart", guest: "bm_fable" };

/**
 * Plays an audio overview's script with two on-device voices. The server only wrote the script; the
 * speech is made here, a turn ahead of what is playing, and the transcript follows along.
 */
export function PodcastPlayer({ title, segments }: { title: string; segments: Segment[] }) {
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(-1);
  const [loading, setLoading] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supported, setSupported] = useState(true);
  const audioRef = useRef<HTMLAudioElement>(null);
  const queueRef = useRef<SpeechQueue | null>(null);
  const sessionRef = useRef(0);
  const turnRefs = useRef<(HTMLParagraphElement | null)[]>([]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- feature detection runs only in the browser
  useEffect(() => setSupported(isOnDeviceTtsSupported()), []);
  useEffect(() => () => { sessionRef.current += 1; queueRef.current?.dispose(); }, []);

  const queue = useCallback(() => {
    queueRef.current ??= new SpeechQueue(segments.map((segment) => ({ text: segment.text, voice: podcastVoices[segment.speaker] })), (percent) => setLoading(percent));
    return queueRef.current;
  }, [segments]);

  const playFrom = useCallback(async (index: number) => {
    const session = ++sessionRef.current;
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause();
    const speech = queue();
    for (let position = index; position < segments.length; position++) {
      setCurrent(position);
      turnRefs.current[position]?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
      setLoading((value) => value ?? 0);
      try {
        const rendered = await speech.render(position);
        if (session !== sessionRef.current) return;
        setLoading(null);
        if (!rendered.url) continue;
        audio.src = rendered.url;
        await audio.play();
        if (position + 1 < segments.length) void speech.render(position + 1).catch(() => undefined);
        return;
      } catch (failure) {
        if (session !== sessionRef.current) return;
        setLoading(null);
        setPlaying(false);
        if (!(failure instanceof DOMException && failure.name === "AbortError")) setError(`The voice failed${failure instanceof Error ? `: ${failure.message}` : ""}.`);
        return;
      }
    }
    setPlaying(false);
    setCurrent(-1);
  }, [queue, segments.length]);

  function toggle() {
    const audio = audioRef.current;
    if (!audio) return;
    setError(null);
    if (current >= 0 && audio.src && loading === null) {
      if (audio.paused) void audio.play(); else audio.pause();
      return;
    }
    if (playing) { sessionRef.current += 1; audio.pause(); setPlaying(false); setLoading(null); return; }
    setPlaying(true);
    void playFrom(Math.max(0, current));
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const file = await queue().combined();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(file);
      link.download = `${title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 80) || "audio-overview"}.wav`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    } catch (failure) {
      setError(`The audio could not be saved${failure instanceof Error ? `: ${failure.message}` : ""}.`);
    } finally {
      setSaving(false);
    }
  }

  if (!supported) {
    return <p className="studio-note">This browser cannot run the voices for audio overviews. The transcript is below.</p>;
  }

  return (
    <div className="podcast-player">
      <div className="podcast-controls">
        <button type="button" className="listen-play" onClick={toggle} aria-label={playing ? "Pause the audio overview" : "Play the audio overview"}>
          {loading !== null ? <Loader2 size={18} className="spin" /> : playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <p className="listen-status" aria-live="polite">
          {loading !== null ? (loading > 0 && loading < 100 ? `Downloading the voices (one time)… ${Math.round(loading)}%` : "Preparing the voices…")
            : current >= 0 ? `Turn ${current + 1} of ${segments.length}` : `${segments.length} turns · voiced on this device`}
        </p>
        <button type="button" className="podcast-save" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={13} className="spin" /> : <Download size={13} />} {saving ? "Rendering…" : "Save audio"}
        </button>
      </div>
      {error ? <p className="studio-error" role="alert">{error}</p> : null}
      <audio
        ref={audioRef}
        onPlay={() => setPlaying(true)}
        onPause={(event) => { if (!event.currentTarget.ended) setPlaying(false); }}
        onEnded={() => void playFrom(current + 1)}
        hidden
      />
      <div className="podcast-transcript">
        {segments.map((segment, index) => (
          <p key={index} ref={(element) => { turnRefs.current[index] = element; }} className={index === current ? "is-speaking" : undefined}>
            <button type="button" onClick={() => { setPlaying(true); void playFrom(index); }} aria-label={`Play from turn ${index + 1}`}>
              <strong>{segment.speaker === "host" ? "Host" : "Guest"}</strong>
            </button>{" "}
            {segment.text}
          </p>
        ))}
      </div>
    </div>
  );
}
