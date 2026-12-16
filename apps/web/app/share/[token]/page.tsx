import { BookOpenText, ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";

import { db } from "@/lib/db";
import { originalHref } from "@/lib/original-link";
import { isShareToken, shareTokenHash } from "@/lib/share-links";

type PageProps = { params: Promise<{ token: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { token } = await params;
  const entry = isShareToken(token) ? await db.entry.findUnique({ where: { shareTokenHash: shareTokenHash(token) }, select: { title: true, summary: true } }) : null;
  return { title: entry?.title ?? "Shared entry", description: entry?.summary ?? undefined };
}

export default async function SharedEntryPage({ params }: PageProps) {
  const { token } = await params;
  const entry = isShareToken(token) ? await db.entry.findUnique({ where: { shareTokenHash: shareTokenHash(token) } }) : null;
  if (!entry) notFound();
  const authors = Array.isArray(entry.publishedBy) ? entry.publishedBy.filter((value): value is string => typeof value === "string") : [];

  return (
    <main className="shared-page">
      <nav className="shared-nav"><Link href="/"><span className="brand-mark"><BookOpenText size={18} /></span> wallaby</Link><span>A shared reading copy</span></nav>
      <article className="shared-article">
        <header className="article-header">
          <p className="article-domain">{entry.domainName}</p>
          <h1>{entry.title}</h1>
          <div className="article-byline">
            {authors.length ? <span>By {authors.join(", ")}</span> : null}
            <span>{entry.readingTime || 1} min read</span>
            {originalHref({ ...entry, originalPath: null }) ? <a href={entry.url} target="_blank" rel="noopener noreferrer">Original <ExternalLink size={13} /></a> : null}
          </div>
        </header>
        {/* eslint-disable-next-line @next/next/no-img-element -- stored images have their own thumbnails (/media/<id>?w=), and next/image would fetch any site's images from the server */}
        {entry.previewPicture ? <img className="reader-hero" src={entry.previewPicture} alt="" decoding="async" fetchPriority="high" /> : null}
        <div className="article-content" dangerouslySetInnerHTML={{ __html: entry.content }} />
      </article>
      <footer className="shared-footer">Saved and shared with Wallaby.</footer>
    </main>
  );
}
