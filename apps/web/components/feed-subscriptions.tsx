"use client";

import { Download, LoaderCircle, Rss, Trash2, Upload } from "lucide-react";
import { useState, type FormEvent } from "react";

import { ConfirmForm } from "@/components/confirm-form";
import type { FeedJson } from "@/lib/feeds/subscriptions";

type ApiFailure = { error?: { message?: string } };

async function failureMessage(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as ApiFailure | null;
  return body?.error?.message ?? fallback;
}

function checkedLabel(feed: FeedJson): string {
  if (!feed.lastCheckedAt) return "Waiting for its first check";
  return `Checked ${new Date(feed.lastCheckedAt).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })}`;
}

/**
 * The Subscriptions settings: add a feed (or a site whose feed Wallaby finds), remove one, and move
 * the list in and out as OPML. Uses the same JSON API as other clients.
 */
export function FeedSubscriptions({ initial }: { initial: FeedJson[] }) {
  const [feeds, setFeeds] = useState(initial);
  const [busy, setBusy] = useState<"add" | "opml" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy("add");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/feeds", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: String(data.get("url") ?? ""), tags: String(data.get("tags") ?? "") }) });
      if (!response.ok) throw new Error(await failureMessage(response, "The feed could not be added"));
      const feed = await response.json() as FeedJson;
      setFeeds((current) => [...current.filter((existing) => existing.id !== feed.id), feed].sort((a, b) => a.title.localeCompare(b.title)));
      setNotice(response.status === 201 ? `Subscribed to ${feed.title}. Its latest articles are being saved.` : `You already subscribe to ${feed.title}.`);
      form.reset();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The feed could not be added");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (feed: FeedJson) => {
    setError(null);
    const response = await fetch(`/api/feeds/${feed.id}`, { method: "DELETE" });
    if (response.ok || response.status === 404) setFeeds((current) => current.filter((existing) => existing.id !== feed.id));
    else setError(await failureMessage(response, "The subscription could not be removed"));
  };

  const importOpml = async (file: File | undefined) => {
    if (!file) return;
    setBusy("opml");
    setError(null);
    setNotice(null);
    try {
      const body = new FormData();
      body.set("file", file);
      const response = await fetch("/api/feeds/opml", { method: "POST", body });
      if (!response.ok) throw new Error(await failureMessage(response, "The OPML file could not be imported"));
      const result = await response.json() as { added: number; skipped: number; items: FeedJson[] };
      setFeeds(result.items);
      setNotice(`Added ${result.added} ${result.added === 1 ? "feed" : "feeds"}${result.skipped ? `; ${result.skipped} already subscribed` : ""}. New feeds are checked within a few minutes.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The OPML file could not be imported");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-content feed-subscriptions">
      <form onSubmit={add} className="rule-form" aria-busy={busy === "add"}>
        <input name="url" required inputMode="url" placeholder="https://example.com/blog" aria-label="Feed or website address" />
        <input name="tags" placeholder="Tags, separated by commas" aria-label="Tags for saved articles" />
        <button className="primary-button" disabled={busy !== null}>{busy === "add" ? <><LoaderCircle size={13} className="spin" aria-hidden /> Finding the feed…</> : "Subscribe"}</button>
      </form>
      <p className="rule-help">Paste a feed or a website; Wallaby finds the feed a site announces. A new subscription saves its 10 latest articles, then checks for new ones every hour.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {notice ? <p className="saved-notice" role="status">{notice}</p> : null}
      <div className="token-list feed-list">
        {feeds.map((feed) => <div key={feed.id}>
          <Rss size={15} />
          <span>
            <strong>{feed.title}</strong>
            <small>{feed.url}</small>
            <small>{checkedLabel(feed)}{feed.tags.length ? ` · ${feed.tags.map((tag) => `#${tag}`).join(" ")}` : ""}</small>
            {feed.error ? <small className="feed-error" role="note">Last check failed: {feed.error}. Retrying {new Date(feed.nextCheckAt).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })}.</small> : null}
          </span>
          <ConfirmForm action={() => remove(feed)} confirm={`Unsubscribe from “${feed.title}”? Articles already saved from it stay in your library.`} confirmLabel="Confirm unsubscribe">
            <button aria-label={`Unsubscribe from ${feed.title}`}><Trash2 size={15} /></button>
          </ConfirmForm>
        </div>)}
        {!feeds.length ? <p className="muted">No subscriptions yet.</p> : null}
      </div>
      <div className="rule-actions">
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a file download, not a page */}
        <a className="secondary-button" href="/api/feeds/opml"><Download size={13} /> Export OPML</a>
        <label className="secondary-button opml-import"><Upload size={13} /><span>{busy === "opml" ? "Importing…" : "Import OPML"}</span><input type="file" name="opml" accept=".opml,.xml,text/x-opml,text/xml,application/xml" aria-label="Import OPML" disabled={busy !== null} onChange={(event) => { void importOpml(event.target.files?.[0]); event.target.value = ""; }} /></label>
      </div>
    </div>
  );
}
