"use client";

import { useCallback, useEffect, useRef } from "react";

/** Listening time is sent about once a minute, and whenever listening stops or the page goes away. */
const flushEverySeconds = 60;

function send(events: { kind: "listen_seconds" | "listen_completed"; entryId: string; value?: number }[]) {
  // keepalive lets the last report leave with the page; failures are ignored, metrics never interrupt reading.
  void fetch("/api/usage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ events }), keepalive: true }).catch(() => undefined);
}

/**
 * Reports how long the reader actually listens to an article and whether they reach the end, for
 * the instance's own usage metrics (`POST /api/usage`, ignored when the reader opted out). Only
 * seconds and the entry id are sent; nothing about the article itself.
 */
export function useListenMetrics(entryId: string | undefined, playing: boolean): { completed: () => void } {
  const seconds = useRef(0);
  // When the listening now under way started being counted; null while nothing plays.
  const since = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (since.current !== null) {
      const now = performance.now();
      seconds.current += (now - since.current) / 1_000;
      since.current = now;
    }
    const value = Math.round(seconds.current);
    seconds.current = 0;
    if (entryId && value > 0) send([{ kind: "listen_seconds", entryId, value }]);
  }, [entryId]);

  // Time is measured from timestamps, so the page wakes once a minute while listening, not every second.
  useEffect(() => {
    if (!playing || !entryId) return;
    since.current = performance.now();
    const timer = window.setInterval(flush, flushEverySeconds * 1_000);
    return () => {
      window.clearInterval(timer);
      flush();
      since.current = null;
    };
  }, [entryId, flush, playing]);

  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [flush]);

  const completed = useCallback(() => {
    flush();
    if (entryId) send([{ kind: "listen_completed", entryId }]);
  }, [entryId, flush]);

  return { completed };
}
