import { ArrowLeft, Search, Trash2, X } from "lucide-react";
import type { Metadata } from "next";
import Form from "next/form";
import Link from "@/components/link";
import { notFound } from "next/navigation";

import { ActionForm } from "@/components/action-form";
import { ConfirmForm } from "@/components/confirm-form";
import { AskPanel } from "@/components/studio/ask-panel";
import { StudioPanel } from "@/components/studio/studio-panel";
import { requireUser } from "@/lib/auth-user";
import { maximumNotebookSources } from "@/lib/ai/sources";
import { threadMessages } from "@/lib/ai/ask";
import { studioArtifacts, studioContext, studioOptions } from "@/lib/ai/studio-view";
import { containsText } from "@/lib/database-provider";
import { db } from "@/lib/db";
import { addNotebookSources, deleteNotebook, removeNotebookSource, updateNotebook } from "@/lib/studio-actions";

type PageProps = { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string | string[] }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const user = await requireUser();
  const { id } = await params;
  const notebook = await db.notebook.findFirst({ where: { id, userId: user.id }, select: { title: true } });
  return { title: notebook?.title ?? "Notebook" };
}

export default async function NotebookPage({ params, searchParams }: PageProps) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const search = typeof query.q === "string" ? query.q.trim().slice(0, 200) : "";
  const notebook = await db.notebook.findFirst({
    where: { id, userId: user.id },
    include: { sources: { orderBy: { addedAt: "asc" }, include: { entry: { select: { id: true, title: true, domainName: true, readingTime: true } } } } },
  });
  if (!notebook) notFound();
  const sourceIds = notebook.sources.map((source) => source.entryId);
  const target = { notebookId: notebook.id };
  const [studio, messages, artifacts, candidates] = await Promise.all([
    studioContext(user.id),
    threadMessages(user.id, target).then((thread) => thread.messages),
    studioArtifacts(user.id, target),
    db.entry.findMany({
      where: { userId: user.id, id: { notIn: sourceIds }, ...(search ? { OR: [{ title: containsText(search) }, { domainName: containsText(search) }] } : {}) },
      orderBy: { createdAt: "desc" },
      select: { id: true, title: true, domainName: true },
      take: 20,
    }),
  ]);
  const room = maximumNotebookSources - sourceIds.length;

  return (
    <div className="settings-page notebook-page">
      <header className="settings-header">
        <Link href="/entries/notebooks" className="back-link"><ArrowLeft size={16} /> Notebooks</Link>
        <div className="notebook-title-row">
          <h1>{notebook.title}</h1>
          <ConfirmForm action={deleteNotebook.bind(null, notebook.id)} confirm={`Delete the notebook “${notebook.title}”? Its conversation and everything made from it are deleted; the articles stay in your library.`}>
            <button className="danger-action" title="Delete notebook" aria-label="Delete notebook"><Trash2 size={16} /></button>
          </ConfirmForm>
        </div>
        {notebook.description ? <p>{notebook.description}</p> : null}
        <details className="notebook-edit">
          <summary>Rename or describe</summary>
          <form action={updateNotebook.bind(null, notebook.id)}>
            <input name="title" defaultValue={notebook.title} maxLength={200} required aria-label="Notebook title" />
            <textarea name="description" defaultValue={notebook.description ?? ""} maxLength={2_000} rows={2} placeholder="What this notebook is for" aria-label="Description" />
            <button className="secondary-button">Save</button>
          </form>
        </details>
      </header>

      <div className="notebook-columns">
        <section className="notebook-sources" aria-label="Sources">
          <h2>Sources <small>{sourceIds.length} of {maximumNotebookSources}</small></h2>
          {notebook.sources.length ? (
            <ol>
              {notebook.sources.map((source, index) => (
                <li key={source.entryId}>
                  <span className="source-number">{index + 1}</span>
                  <Link href={`/entries/${source.entryId}`}><strong>{source.entry.title}</strong><small>{source.entry.domainName}</small></Link>
                  <ActionForm action={removeNotebookSource.bind(null, notebook.id, source.entryId)}>
                    <button className="icon-button" aria-label={`Remove ${source.entry.title}`} title="Remove from notebook"><X size={14} /></button>
                  </ActionForm>
                </li>
              ))}
            </ol>
          ) : <p className="muted">Add articles from your library to start.</p>}

          {room > 0 ? (
            <details className="notebook-add" open={!notebook.sources.length || Boolean(search)}>
              <summary>Add articles</summary>
              <Form action={`/entries/notebooks/${notebook.id}`} className="notebook-search">
                <input type="search" name="q" defaultValue={search} placeholder="Search your library" aria-label="Search your library" />
                <button className="secondary-button" aria-label="Search"><Search size={15} /></button>
              </Form>
              {candidates.length ? (
                <ActionForm action={addNotebookSources.bind(null, notebook.id)} className="notebook-candidates">
                  <ul>
                    {candidates.map((entry) => (
                      <li key={entry.id}><label><input type="checkbox" name="entryId" value={entry.id} /> <span>{entry.title}<small>{entry.domainName}</small></span></label></li>
                    ))}
                  </ul>
                  <button className="primary-button">Add selected</button>
                </ActionForm>
              ) : <p className="muted">{search ? `Nothing else in your library matches “${search}”.` : "Every article is already here."}</p>}
            </details>
          ) : null}
        </section>

        <div className="notebook-work">
          <section className="assistant-section" aria-label="Ask">
            <h2>Ask your sources</h2>
            <AskPanel
              target={target}
              initialMessages={messages}
              access={studio.access.ask}
              placeholder={sourceIds.length ? "Ask across these articles…" : "Add sources, then ask"}
              suggestions={sourceIds.length > 1 ? ["Where do these sources agree, and where do they differ?", "What are the main themes?"] : []}
            />
          </section>
          <section className="assistant-section" aria-label="Studio">
            <h2>Studio</h2>
            <StudioPanel target={target} options={studioOptions(studio.access)} initialArtifacts={artifacts} />
          </section>
        </div>
      </div>
    </div>
  );
}
