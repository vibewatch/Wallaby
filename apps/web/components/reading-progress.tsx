"use client";

import { ArrowUp, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { useToast } from "@/components/toast";
import { scrollBehavior } from "@/lib/motion";
import { clampProgress, progressPercent, shouldResume, stillAway } from "@/lib/reading-progress";

/** How often an actively scrolling reader writes progress back to the server. */
const SAVE_INTERVAL_MS = 4_000;

/** Ignore sub-percent scroll jitter so a still page issues no writes. */
const SAVE_DELTA = 0.01;

type Props = {
  entryId: string;
  initialProgress: number;
  archiveOnFinish: boolean;
};

/**
 * Owns the reader's scroll position: paints the progress bar, restores where
 * the reader left off, and persists forward movement. The article itself stays
 * a server component; this only reads its geometry via `[data-reading-target]`.
 */
export function ReadingProgress({ entryId, initialProgress, archiveOnFinish }: Props) {
  const toast = useToast();
  const [progress, setProgress] = useState(clampProgress(initialProgress));
  const [dismissed, setDismissed] = useState(false);
  const saved = useRef(clampProgress(initialProgress));
  const latest = useRef(clampProgress(initialProgress));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bar = useRef<HTMLSpanElement>(null);
  // Where the page opened is restored once. Starring, archiving, or tagging renders the page again
  // with the stored (furthest) progress, which must not measure, re-listen, and scroll the reader there.
  const [opened] = useState(initialProgress);
  // Whether we resume depends only on the stored value, so it is derived rather
  // than discovered in the effect that performs the scroll.
  const resuming = shouldResume(opened) && !dismissed;

  const persist = useCallback((value: number, beacon: boolean) => {
    if (value === saved.current || (Math.abs(value - saved.current) < SAVE_DELTA && value !== 1)) return;
    const body = JSON.stringify({ progress: value, archive: archiveOnFinish });
    const url = `/api/entries/${entryId}/progress`;
    // A page being unloaded cannot await fetch; sendBeacon survives teardown.
    if (beacon && typeof navigator !== "undefined" && navigator.sendBeacon?.(url, new Blob([body], { type: "application/json" }))) return;
    const failed = () => toast({ message: "Reading progress could not be saved. It will retry when you reconnect or continue reading.", tone: "danger" });
    void fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).then((response) => {
      if (response.ok) saved.current = value;
      else failed();
    }, failed);
  }, [archiveOnFinish, entryId, toast]);

  useEffect(() => {
    const target = document.querySelector<HTMLElement>("[data-reading-target]");
    if (!target) return;

    const measure = () => {
      const rect = target.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      // The last viewport of an article is readable without scrolling, so the
      // scrollable span ends one viewport before the element's true bottom.
      const span = Math.max(1, target.offsetHeight - window.innerHeight * 0.65);
      return clampProgress((window.scrollY - top + window.innerHeight * 0.65) / span);
    };

    // After a jump to a footnote or a heading in the article, the place before the jump is what counts
    // as read, until the reader is back near it: a footnote at the end doesn't finish the article.
    let jumpedFrom: number | null = null;
    const onJump = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a[href^='#']");
      if (link && target.contains(link)) jumpedFrom ??= latest.current;
    };

    // Scroll events come faster than frames: the work is done once a frame. The bar is drawn
    // directly; React re-renders only when the whole percent the bar announces changes.
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const update = () => {
      frame = 0;
      const value = measure();
      if (bar.current) bar.current.style.transform = `scaleX(${value})`;
      setProgress((current) => (progressPercent(current) === progressPercent(value) ? current : value));
      jumpedFrom = stillAway(jumpedFrom, value);
      if (jumpedFrom !== null) return;
      latest.current = value;
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        persist(latest.current, false);
      }, SAVE_INTERVAL_MS);
    };

    const onLeave = () => {
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      persist(latest.current, true);
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") onLeave(); };
    const onOnline = () => persist(latest.current, false);

    target.addEventListener("click", onJump);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);

    // Restore before the first scroll event so the reader lands where they
    // stopped rather than watching the page jump after they start reading.
    const start = clampProgress(opened);
    if (shouldResume(start)) {
      const rect = target.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      const span = Math.max(1, target.offsetHeight - window.innerHeight * 0.65);
      window.scrollTo({ top: top + start * span - window.innerHeight * 0.65, behavior: "instant" as ScrollBehavior });
    }
    update();

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      target.removeEventListener("click", onJump);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
      onLeave();
    };
  }, [opened, persist]);

  return (
    <>
      <div className="reading-progress-bar" role="progressbar" aria-label="Reading progress" aria-valuenow={progressPercent(progress)} aria-valuemin={0} aria-valuemax={100}>
        <span ref={bar} style={{ transform: `scaleX(${clampProgress(progress)})` }} />
      </div>
      {resuming ? (
        <div className="resume-notice" role="status">
          <span>Picked up where you left off.</span>
          <button type="button" onClick={() => { window.scrollTo({ top: 0, behavior: scrollBehavior() }); setDismissed(true); }}>
            <ArrowUp size={13} /> Start from the top
          </button>
          <button type="button" className="resume-dismiss" aria-label="Dismiss" onClick={() => setDismissed(true)}><X size={13} /></button>
        </div>
      ) : null}
    </>
  );
}
