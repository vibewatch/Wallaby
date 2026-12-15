import { Archive, Clock3, ExternalLink, Globe2, Play, Star } from "lucide-react";
import Link from "@/components/link";

import { ActionForm } from "@/components/action-form";
import { QueueButton } from "@/components/listening/queue-button";
import { toggleArchived, toggleStarred } from "@/lib/actions";
import { entryHref } from "@/lib/entry-list";
import { mediaThumbnail, mediaThumbnailSet } from "@/lib/media-access";
import { originalHref } from "@/lib/original-link";
import { clampProgress, isFinished, isStarted, progressLabel } from "@/lib/reading-progress";
import { searchSnippet, type LibraryEntry, type SearchTokens } from "@/lib/search";

/** How wide a card's cover is drawn (CSS pixels), per layout: phones show list covers across the card. */
function coverSizes(grid: boolean, compact: boolean): string {
  if (grid) return "(max-width: 720px) 100vw, 400px";
  return compact ? "(max-width: 720px) 85px, 112px" : "(max-width: 720px) 100vw, 160px";
}

export function EntryCard({ entry, list = "", selectionFormId, highlight = null, compact = false, grid = false, displayThumbnail = true, readingSpeed = 200 }: {
  entry: LibraryEntry;
  /** The library query this card is listed under, so the reader can return to it. */
  list?: string;
  selectionFormId?: string;
  /** Search terms to preview in context instead of the stored summary. */
  highlight?: SearchTokens | null;
  compact?: boolean;
  /** Listed in the grid layout rather than as rows. */
  grid?: boolean;
  displayThumbnail?: boolean;
  readingSpeed?: number;
}) {
  const archiveAction = toggleArchived.bind(null, entry.id);
  const starAction = toggleStarred.bind(null, entry.id);
  const progress = clampProgress(entry.readingProgress);
  const progressText = progressLabel(progress);
  const href = entryHref(entry.id, list);
  const original = originalHref(entry);
  const snippet = highlight ? searchSnippet(entry.content ?? "", highlight) : null;
  return (
    <article className={`entry-card${compact ? " compact" : ""}${displayThumbnail ? "" : " no-thumbnail"}`} data-entry-card={entry.id}>
      {selectionFormId ? <input className="entry-select" type="checkbox" name="ids" value={entry.id} form={selectionFormId} aria-label={`Select ${entry.title}`} /> : null}
      {displayThumbnail ? <Link href={href} className="entry-cover" aria-hidden="true" tabIndex={-1}>
        {/* eslint-disable-next-line @next/next/no-img-element -- stored images have their own thumbnails (/media/<id>?w=), and next/image would fetch any site's images from the server */}
        {entry.previewPicture ? <img src={mediaThumbnail(entry.previewPicture, 640)} srcSet={mediaThumbnailSet(entry.previewPicture)} sizes={coverSizes(grid, compact)} alt="" loading="lazy" decoding="async" /> : <span className="cover-placeholder"><span>{entry.domainName?.slice(0, 1).toUpperCase() ?? "W"}</span><small>{entry.domainName ?? "Saved reading"}</small></span>}
      </Link> : null}
      <div className="entry-card-body">
        <div className="entry-meta">
          <span>{entry.domainName ?? "Saved article"}</span>
          <span>·</span>
          <span>{relativeDate(entry.createdAt)}</span>
        </div>
        <Link href={href} className="entry-title" data-shortcut="open"><h2>{entry.title}</h2></Link>
        {snippet ? (
          <p className="entry-summary">{snippet.map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</p>
        ) : entry.summary ? <p className="entry-summary">{entry.summary}</p> : null}
        {isStarted(progress) ? (
          <div className="entry-progress" title={progressText ?? undefined}>
            <span style={{ transform: `scaleX(${progress})` }} />
          </div>
        ) : null}
        <div className="entry-card-footer">
          <div className="entry-facts">
            {entry.videoId
              ? <span aria-label={entry.videoSeconds ? `Video, ${videoLength(entry.videoSeconds)}` : "Video"}><Play size={14} /> {entry.videoSeconds ? videoLength(entry.videoSeconds) : "Video"}</span>
              : <span><Clock3 size={14} /> {adjustedReadingTime(entry.readingTime, readingSpeed)} min</span>}
            {progressText ? <span className={isFinished(progress) ? "entry-progress-text finished" : "entry-progress-text"}>{progressText}</span> : null}
            {entry.language ? <span>{entry.language.split(/[-_]/)[0].toUpperCase()}</span> : null}
            {entry.tags.slice(0, 3).map((tag) => <Link key={tag.id} href={`/entries?tag=${tag.slug}`}>#{tag.label}</Link>)}
          </div>
          <div className="card-actions">
            <ActionForm action={starAction}><button data-shortcut="star" className={entry.starred ? "active" : ""} aria-label="Star entry" aria-pressed={entry.starred}><Star size={17} fill={entry.starred ? "currentColor" : "none"} /></button></ActionForm>
            <ActionForm action={archiveAction}><button data-shortcut="archive" className={entry.archived ? "active" : ""} aria-label="Archive entry" aria-pressed={entry.archived}><Archive size={17} /></button></ActionForm>
            <QueueButton entryId={entry.id} language={entry.language} title={entry.title} iconOnly />
            {original ? <a href={original} target="_blank" rel="noopener noreferrer" aria-label="Open original" data-shortcut="original"><ExternalLink size={17} /></a> : null}
            <Link href={`/entries?view=same-domain&entry=${entry.id}`} aria-label={`More from ${entry.domainName ?? "this domain"}`}><Globe2 size={17} /></Link>
          </div>
        </div>
      </div>
    </article>
  );
}

function relativeDate(date: Date): string {
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 30) return `${days} days ago`;
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" }).format(date);
}

/** A video's length as the player shows it: 4:05, or 1:02:09. */
function videoLength(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

function adjustedReadingTime(readingTime: number, readingSpeed: number): number {
  return Math.max(1, Math.ceil(readingTime * 200 / readingSpeed));
}
