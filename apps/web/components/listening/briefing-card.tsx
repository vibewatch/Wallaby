"use client";

import { Play, Radio } from "lucide-react";
import Link from "@/components/link";

import { useListening, type QueueItemJson } from "@/components/listening/listening-provider";
import type { SerializedBriefing } from "@/lib/briefings";

const skipped: Record<string, string> = {
  no_new_articles: "Nothing new was saved, so there is no briefing today.",
  credits: "Today's briefing was skipped: there were not enough credits left this period.",
  plan: "Daily briefings come with Wallaby Pro.",
  unavailable: "Daily briefings are not set up on this instance.",
};

/** "Today's briefing" at the top of the library: play it, or why there is none. */
export function BriefingCard({ briefing }: { briefing: SerializedBriefing }) {
  const listening = useListening();

  async function play() {
    const response = await fetch("/api/listen-queue");
    const items = response.ok ? ((await response.json()) as { items: QueueItemJson[] }).items : [];
    const queued = items.find((item) => item.artifact?.id === briefing.artifactId);
    if (queued) { await listening.playQueue(queued.id); return; }
    const artifact = await (await fetch(`/api/ai/artifacts/${briefing.artifactId}`)).json() as { id: string; title: string | null; content: { segments?: { speaker: "host" | "guest"; text: string }[] } | null };
    if (artifact.content?.segments?.length) listening.play({ kind: "artifact", id: artifact.id, title: artifact.title ?? "Today's briefing", turns: artifact.content.segments });
  }

  const ready = briefing.status === "ready" && briefing.artifactId;
  const message = briefing.status === "skipped" ? skipped[briefing.reason ?? ""] ?? "Today's briefing was skipped."
    : briefing.status === "failed" ? "Today's briefing could not be made. Nothing was charged; it will try again tomorrow."
      : !ready ? "Today's briefing is being made…" : null;

  return (
    <section className={`briefing-card${ready ? "" : " quiet"}`} aria-label="Today's briefing">
      <span className="continue-icon"><Radio size={24} strokeWidth={1.5} /></span>
      <div>
        <p className="eyebrow">Today&apos;s briefing</p>
        {ready ? (
          <>
            <h2>{briefing.minutes} min · {briefing.entries.length} {briefing.entries.length === 1 ? "article" : "articles"}</h2>
            <p>{briefing.entries.slice(0, 3).map((entry) => entry.title).join(" · ")}{briefing.entries.length > 3 ? " …" : ""}</p>
          </>
        ) : <p>{message}{briefing.reason === "credits" || briefing.reason === "plan" ? <> <Link href="/entries/plans">See plans</Link></> : null}</p>}
      </div>
      {ready ? <button type="button" className="continue-action" onClick={() => void play()}><Play size={17} /> Play</button> : null}
    </section>
  );
}
