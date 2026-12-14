"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useToast } from "@/components/toast";
import type { BriefingSettings } from "@/lib/briefing-settings";
import type { ReviewSettings } from "@/lib/review";

type ListeningPreferences = { autoArchiveListened: boolean; briefing: BriefingSettings; review: ReviewSettings };

function timeZones(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return all.includes(current) ? all : [current, ...all];
}

/**
 * Listening preferences, the daily briefing, and highlight review, saved through `PATCH /api/preferences` so the
 * apps and the web share them.
 */
export function ListeningSettings({ initial, briefingIncluded }: { initial: ListeningPreferences; briefingIncluded: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const [autoArchive, setAutoArchive] = useState(initial.autoArchiveListened);
  const [briefing, setBriefing] = useState(initial.briefing);
  const [review, setReview] = useState(initial.review);
  const [saving, setSaving] = useState(false);
  const [zones, setZones] = useState<string[]>([initial.briefing.timezone]);

  // Before the first briefing, suggest this device's time zone.
  useEffect(() => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    /* eslint-disable react-hooks/set-state-in-effect -- time zones are known only in the browser */
    if (!initial.briefing.enabled && initial.briefing.timezone === "UTC" && local) setBriefing((current) => ({ ...current, timezone: local }));
    setZones(timeZones(initial.briefing.timezone === "UTC" && local ? local : initial.briefing.timezone));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [initial.briefing.enabled, initial.briefing.timezone]);

  const change = (patch: Partial<BriefingSettings>) => setBriefing((current) => ({ ...current, ...patch }));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const source = briefing.source.kind === "tag" ? briefing.source : { kind: briefing.source.kind, ...(briefing.source.limit ? { limit: briefing.source.limit } : {}) };
      const response = await fetch("/api/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ autoArchiveListened: autoArchive, briefing: { ...briefing, source }, review }),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => null) as { error?: { details?: { message: string }[] } } | null;
        toast({ message: failure?.error?.details?.[0]?.message ?? "Your listening settings could not be saved.", tone: "danger" });
        return;
      }
      toast({ message: "Listening settings saved.", tone: "success" });
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="settings-form listening-settings" onSubmit={save}>
      <label className="settings-toggle"><input type="checkbox" name="autoArchiveListened" checked={autoArchive} onChange={(event) => setAutoArchive(event.target.checked)} /><span>Archive articles when I finish listening to them</span></label>
      <fieldset>
        <legend>Daily briefing</legend>
        <p className="rule-help">Every morning, the articles you saved become a short two-host audio overview at the front of your listen queue. It costs the credits of an audio overview{briefingIncluded ? "" : " and comes with Wallaby Pro"}; days with nothing new are skipped for free.</p>
        <label className="settings-toggle"><input type="checkbox" name="briefingEnabled" checked={briefing.enabled} onChange={(event) => change({ enabled: event.target.checked })} /><span>Make a daily briefing</span></label>
        <label><span>Time</span><input type="time" name="briefingTime" value={briefing.time} onChange={(event) => change({ time: event.target.value })} aria-label="Briefing time" required /></label>
        <label><span>Time zone</span><select name="briefingTimezone" value={briefing.timezone} onChange={(event) => change({ timezone: event.target.value })} aria-label="Briefing time zone">
          {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
        </select></label>
        <label><span>Articles</span><select name="briefingSource" value={briefing.source.kind} onChange={(event) => change({ source: { ...briefing.source, kind: event.target.value as BriefingSettings["source"]["kind"] } })} aria-label="Briefing articles">
          <option value="recent">Saved in the last day</option>
          <option value="unread">My newest unread</option>
          <option value="tag">Tagged</option>
        </select></label>
        {briefing.source.kind === "tag" ? (
          <label><span>Tag</span><input name="briefingTag" value={briefing.source.tag ?? ""} onChange={(event) => change({ source: { ...briefing.source, tag: event.target.value } })} aria-label="Briefing tag" required /></label>
        ) : null}
        <label><span>At most</span><select name="briefingLimit" value={briefing.source.limit ?? 10} onChange={(event) => change({ source: { ...briefing.source, limit: Number(event.target.value) } })} aria-label="Briefing article limit">
          {[3, 5, 10].map((limit) => <option key={limit} value={limit}>{limit} articles</option>)}
        </select></label>
        <label><span>Length</span><select name="briefingLength" value={briefing.length} onChange={(event) => change({ length: Number(event.target.value) as BriefingSettings["length"] })} aria-label="Briefing length">
          {[5, 10, 15].map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
        </select></label>
      </fieldset>
      <fieldset id="review">
        <legend>Highlight review</legend>
        <p className="rule-help">A few of your highlights come back each day at the top of your library, a week after you make them. Ones you remember come back less often (after 3, 7, 21, then 60 days); the ones to see again, tomorrow.</p>
        <label className="settings-toggle"><input type="checkbox" name="reviewEnabled" checked={review.enabled} onChange={(event) => setReview({ ...review, enabled: event.target.checked })} /><span>Show today&apos;s review</span></label>
        <label><span>Each day</span><select name="reviewPerDay" value={review.perDay} onChange={(event) => setReview({ ...review, perDay: Number(event.target.value) })} aria-label="Highlights to review each day">
          {[3, 5, 10].map((count) => <option key={count} value={count}>{count} highlights</option>)}
        </select></label>
        <label className="settings-toggle"><input type="checkbox" name="reviewInBriefing" checked={review.inBriefing} onChange={(event) => setReview({ ...review, inBriefing: event.target.checked })} /><span>Close the daily briefing with one or two of them, at no extra cost</span></label>
      </fieldset>
      <button className="primary-button" disabled={saving}>Save listening settings</button>
    </form>
  );
}
