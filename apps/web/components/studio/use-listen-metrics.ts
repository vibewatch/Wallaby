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
export function useListenMetrics(entryId: string | undefined, playing: boolean, paused: () => boolean = () => false): { completed: () => void } {
  const seconds = useRef(0);
  // Read at each tick; kept out of the effect's dependencies so re-renders do not restart the count.
  const pausedRef = useRef(paused);
  useEffect(() => { pausedRef.current = paused; });

  const flush = useCallback(() => {
    const value = Math.round(seconds.current);
    seconds.current = 0;
    if (entryId && value > 0) send([{ kind: "listen_seconds", entryId, value }]);
  }, [entryId]);

  useEffect(() => {
    if (!playing || !entryId) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      if (!pausedRef.current()) seconds.current += (now - last) / 1_000;
      last = now;
      if (seconds.current >= flushEverySeconds) flush();
    }, 1_000);
    return () => {
      window.clearInterval(timer);
      if (!pausedRef.current()) seconds.current += (performance.now() - last) / 1_000;
      flush();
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
