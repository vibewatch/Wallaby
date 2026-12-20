import { Archive, ArrowLeft, ArrowRight, Download, ExternalLink, RefreshCw, Share2, Star, Trash2, X } from "lucide-react";
import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import type { CSSProperties } from "react";

import { ArticleAnnotator } from "@/components/article-annotator";
import { ActionForm } from "@/components/action-form";
import { ConfirmForm } from "@/components/confirm-form";
import { ParagraphTarget } from "@/components/paragraph-target";
import { ReadingProgress } from "@/components/reading-progress";
import { ParallelTranslation } from "@/components/studio/parallel-translation";
import { QueueButton } from "@/components/listening/queue-button";
import { ReaderListen } from "@/components/listening/reader-listen";
import { ReaderAssistant } from "@/components/studio/reader-assistant";
import { TagInput } from "@/components/tag-input";
import {
  addAnnotation,
  addTag,
  deleteAnnotation,
  deleteEntry,
  refetchEntry,
  removeTag,
  toggleArchivedInReader,
  toggleShare,
  toggleStarred,
  updateAnnotation,
  updateEntryTitle,
} from "@/lib/actions";
import { parseAnchors } from "@/lib/annotation-anchors";
import { requireUser } from "@/lib/auth-user";
import { serializeArtifact } from "@/lib/ai/serialize";
import { invalidateStaleTranslations } from "@/lib/ai/artifacts";
import { threadMessages } from "@/lib/ai/ask";
import { studioArtifacts, studioContext, studioOptions } from "@/lib/ai/studio-view";
import { articleParagraphs } from "@/lib/ai/sources";
import { featureCredits, translationCredits } from "@/lib/billing/plans";
import { db } from "@/lib/db";
import { tagSuggestions } from "@/lib/entries";
import { entryHref, findListNeighbours, libraryHref, readListParam } from "@/lib/entry-list";
import { parseReaderTint, readerFontFamily } from "@/lib/preferences";
import { originalHref } from "@/lib/original-link";
import { sharePath } from "@/lib/share-links";
import { recordUsageEvent } from "@/lib/usage";
import { languageName, translationLanguage } from "@/lib/translation-language";

type PageProps = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const user = await requireUser();
  const { id } = await params;
  // Scoped to the owner: the document title must not reveal another reader's entry.
  const entry = await db.entry.findFirst({ where: { id, userId: user.id }, select: { title: true } });
  return { title: entry?.title ?? "Entry" };
}

export default async function EntryPage({ params, searchParams }: PageProps) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const alreadySaved = query.saved === "existing";
  // Present only when the entry was opened from a library list.
  const list = readListParam(query.list);
  const [entry, preference, tagLabels] = await Promise.all([
    db.entry.findFirst({
      where: { id, userId: user.id },
      include: { tags: true, annotations: { orderBy: { createdAt: "desc" } } },
    }),
    db.userPreference.findUnique({ where: { userId: user.id } }),
    tagSuggestions(user.id),
  ]);
  if (!entry) notFound();
  after(() => recordUsageEvent(user.id, "opened", { entryId: entry.id }));
  const target = { entryId: entry.id };
  const parallelLanguage = translationLanguage(preference);
  await invalidateStaleTranslations(user.id, entry.id);
  const [neighbours, studio, messages, artifacts, latest, notebooks, translation] = await Promise.all([
    list ? findListNeighbours(user.id, list, entry, preference?.readingSpeed ?? 200) : null,
    studioContext(user.id),
    threadMessages(user.id, target).then((thread) => thread.messages),
    studioArtifacts(user.id, target, ["briefing", "study_guide", "faq", "timeline", "mind_map", "audio_overview", "illustration"]),
    db.aiArtifact.findMany({ where: { userId: user.id, entryId: entry.id, notebookId: null, kind: "summary", status: { not: "failed" } }, orderBy: { createdAt: "desc" } }),
    db.notebook.findMany({ where: { userId: user.id }, orderBy: { updatedAt: "desc" }, select: { id: true, title: true }, take: 50 }),
    db.aiArtifact.findFirst({ where: { userId: user.id, entryId: entry.id, kind: "translation", language: parallelLanguage }, orderBy: { createdAt: "desc" } }),
  ]);
  const translationEstimate = translationCredits(articleParagraphs(entry.content).reduce((total, paragraph) => total + paragraph.length, 0));
  const summary = latest.find((artifact) => artifact.kind === "summary");

  const authors = Array.isArray(entry.publishedBy) ? entry.publishedBy.filter((value): value is string => typeof value === "string") : [];
  const readerStyle = {
    "--reader-width": `${preference?.maxWidth ?? 760}px`,
    "--reader-font": readerFontFamily(preference?.font),
    "--reader-size": `${preference?.fontSize ?? 1}rem`,
    "--reader-line-height": preference?.lineHeight ?? 1.75,
    "--reader-letter-spacing": `${preference?.letterSpacing ?? 0}em`,
  } as CSSProperties;
  const readingTime = Math.max(1, Math.ceil(entry.readingTime * 200 / (preference?.readingSpeed ?? 200)));
  const original = originalHref(entry);
  const shared = sharePath(entry);
  return (
    <div className="reader-page">
      <ReadingProgress key={entry.id} entryId={entry.id} initialProgress={entry.readingProgress} archiveOnFinish={preference?.actionMarkAsRead ?? false} />
      <header className="reader-toolbar">
        <Link href={libraryHref(list)} className="back-link" data-shortcut="back"><ArrowLeft size={17} /> Library</Link>
        <div className="reader-actions">
          <ActionForm action={toggleStarred.bind(null, entry.id)}><button data-shortcut="star" className={entry.starred ? "active" : ""} title="Star" aria-label="Star" aria-pressed={entry.starred}><Star size={17} fill={entry.starred ? "currentColor" : "none"} /></button></ActionForm>
          <ActionForm action={toggleArchivedInReader.bind(null, entry.id)}><input type="hidden" name="list" value={list} /><button data-shortcut="archive" className={entry.archived ? "active" : ""} title={entry.archived ? "Mark unread" : "Archive"} aria-label="Archive" aria-pressed={entry.archived}><Archive size={17} /></button></ActionForm>
          <ActionForm action={refetchEntry.bind(null, entry.id)}><button data-shortcut="refetch" title="Fetch article again" aria-label="Fetch article again"><RefreshCw size={17} /></button></ActionForm>
          <form action={toggleShare.bind(null, entry.id)}><button className={shared ? "active" : ""} title="Public sharing" aria-label="Public sharing" aria-pressed={Boolean(shared)}><Share2 size={17} /></button></form>
          {original ? <a href={original} target="_blank" rel="noopener noreferrer" title={entry.originalPath ? "Download the original PDF" : "Open original"} aria-label={entry.originalPath ? "Download the original PDF" : "Open original"} data-shortcut="original"><ExternalLink size={17} /></a> : null}
          <ConfirmForm action={deleteEntry.bind(null, entry.id)} confirm={`Delete “${entry.title}”? This removes the saved copy and cannot be undone.`}>
            <input type="hidden" name="list" value={list} />
            <button className="danger-action" title="Delete" aria-label="Delete"><Trash2 size={17} /></button>
          </ConfirmForm>
        </div>
      </header>

      <div className="reader-columns">
        <article className="reader-article" style={readerStyle} data-tint={parseReaderTint(preference?.readerTint)} data-reading-target>
          {preference?.customCss ? <style>{`.reader-article > .article-content { ${preference.customCss} }`}</style> : null}
          <header className="article-header">
            <p className="article-domain"><Link href={`/entries?view=same-domain&entry=${entry.id}`}>{entry.domainName}</Link></p>
            <div className="article-title-row"><h1>{entry.title}</h1><details><summary>Edit title</summary><form action={updateEntryTitle.bind(null, entry.id)}><input name="title" defaultValue={entry.title} required aria-label="Entry title" /><button>Save</button></form></details></div>
            <div className="article-byline">
              {authors.length ? <span>By {authors.join(", ")}</span> : null}
              {entry.publishedAt ? <span>{entry.publishedAt.toLocaleDateString("en", { dateStyle: "long" })}</span> : null}
              <span>{readingTime} min read</span>
              <ReaderListen entry={{ id: entry.id, title: entry.title, domain: entry.domainName, image: entry.previewPicture, language: entry.language, listenParagraph: entry.listenParagraph }} />
              <QueueButton entryId={entry.id} language={entry.language} title={entry.title} />
              <ParallelTranslation
                entryId={entry.id}
                language={parallelLanguage}
                languageLabel={languageName(parallelLanguage)}
                credits={translationEstimate}
                access={studio.access.translation}
                initial={translation ? serializeArtifact(translation) : null}
              />
            </div>
            <div className="reader-tags">
              {entry.tags.map((tag) => (
                <span key={tag.id}>#{tag.label}<form action={removeTag.bind(null, entry.id, tag.id)}><button aria-label={`Remove ${tag.label}`}><X size={12} /></button></form></span>
              ))}
              <details><summary>+ tag</summary><form action={addTag.bind(null, entry.id)}><TagInput name="tags" placeholder="design, research" label="Add tags" suggestions={tagLabels.filter((label) => !entry.tags.some((tag) => tag.label === label))} required /><button>Add</button></form></details>
            </div>
            {shared ? <p className="share-notice"><Share2 size={14} /> Public link: <Link href={shared}>{shared.slice(0, 16)}…</Link></p> : null}
            {alreadySaved ? <p className="saved-notice" role="status">This article was already in your library — saved {entry.createdAt.toLocaleDateString("en", { dateStyle: "long" })}.</p> : null}
            {entry.snapshotUrl ? <p className="snapshot-notice">Wallaby could not get this page from its site, so it was saved from the Internet Archive&apos;s copy{entry.snapshotAt ? ` of ${entry.snapshotAt.toLocaleDateString("en", { dateStyle: "long" })}` : ""}. <a href={entry.snapshotUrl} target="_blank" rel="noopener noreferrer">View the snapshot</a></p> : null}
            {entry.isNotParsed ? <p className="extraction-warning">{!entry.content && entry.extractionError?.includes("The link is saved") ? entry.extractionError : "Wallaby could not isolate the full article. You can refetch it or open the original page."}</p> : null}
          </header>
          {/* eslint-disable-next-line @next/next/no-img-element -- stored images have their own thumbnails (/media/<id>?w=), and next/image would fetch any site's images from the server */}
          {entry.previewPicture ? <img className="reader-hero" src={entry.previewPicture} alt="" decoding="async" fetchPriority="high" /> : null}
          <ArticleAnnotator
            entryId={entry.id}
            html={entry.content}
            annotations={entry.annotations.map((annotation) => ({
              id: annotation.id,
              quote: annotation.quote,
              color: annotation.color,
              ranges: Array.isArray(annotation.ranges) ? annotation.ranges.filter(isRangeSelector) : [],
              anchors: parseAnchors(annotation.anchors),
              detached: annotation.detached,
            }))}
          />
          <ParagraphTarget />
          {neighbours?.previous || neighbours?.next ? (
            <nav className="reader-pager" aria-label="More in this list">
              {neighbours.previous ? <Link href={entryHref(neighbours.previous.id, list)} rel="prev" data-shortcut="previous-entry"><ArrowLeft size={16} /><span><small>Previous</small>{neighbours.previous.title}</span></Link> : <span />}
              {neighbours.next ? <Link href={entryHref(neighbours.next.id, list)} rel="next" data-shortcut="next-entry" className="next"><span><small>Next</small>{neighbours.next.title}</span><ArrowRight size={16} /></Link> : null}
            </nav>
          ) : null}
        </article>

        <ReaderAssistant
          entryId={entry.id}
          noteCount={entry.annotations.length}
          summary={summary ? serializeArtifact(summary) : null}
          summaryAccess={studio.access.summary}
          summaryCredits={featureCredits.summary}
          askAccess={studio.access.ask}
          messages={messages}
          studioOptions={studioOptions(studio.access)}
          artifacts={artifacts}
          notebooks={notebooks}
          notes={(
            <>
              <form action={addAnnotation.bind(null, entry.id)} className="annotation-form">
                <textarea name="quote" placeholder="Optional quote from the article" rows={2} />
                <textarea name="text" placeholder="Capture a thought…" rows={4} required />
                <button className="primary-button">Add note</button>
              </form>
              <div className="annotation-list">
                {entry.annotations.map((annotation) => (
                  <article key={annotation.id}>
                    {annotation.quote ? <blockquote>{annotation.quote}</blockquote> : null}
                    {annotation.detached ? <p className="annotation-detached">Not found in the article&apos;s current text</p> : null}
                    {annotation.text ? <p>{annotation.text}</p> : null}
                    {/* Keyed on the edit time so a saved edit closes and shows the new text. */}
                    <details className="annotation-edit" key={annotation.updatedAt.toISOString()}>
                      <summary>Edit note</summary>
                      <form action={updateAnnotation.bind(null, entry.id, annotation.id)}>
                        <textarea name="text" defaultValue={annotation.text} rows={4} required maxLength={10_000} aria-label="Note text" />
                        <button className="secondary-button">Save note</button>
                      </form>
                    </details>
                    <footer><time>{annotation.createdAt.toLocaleDateString()}</time><form action={deleteAnnotation.bind(null, entry.id, annotation.id)}><button>Delete</button></form></footer>
                  </article>
                ))}
                {!entry.annotations.length ? <p className="annotation-empty">Notes and highlights help ideas survive beyond the reading session.</p> : null}
              </div>
              {entry.annotations.length ? <a className="secondary-button annotation-export" href={`/api/entries/${entry.id}/annotations/export.md`} download><Download size={13} /> Export highlights as Markdown</a> : null}
            </>
          )}
        />
      </div>
    </div>
  );
}

function isRangeSelector(value: unknown): value is { start: string; startOffset: number; end: string; endOffset: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const selector = value as Record<string, unknown>;
  return typeof selector.start === "string" && typeof selector.end === "string" && Number.isInteger(selector.startOffset) && Number.isInteger(selector.endOffset);
}
