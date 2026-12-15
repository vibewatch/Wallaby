import { BookOpen, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "@/components/link";

import { UpgradeNote } from "@/components/studio/upgrade-note";
import { requireUser } from "@/lib/auth-user";
import { studioContext } from "@/lib/ai/studio-view";
import { db } from "@/lib/db";
import { createNotebook } from "@/lib/studio-actions";

export const metadata: Metadata = { title: "Notebooks" };

export default async function NotebooksPage() {
  const user = await requireUser();
  const [notebooks, studio] = await Promise.all([
    db.notebook.findMany({
      where: { userId: user.id },
      orderBy: { updatedAt: "desc" },
      include: { _count: { select: { sources: true, artifacts: true } } },
    }),
    studioContext(user.id),
  ]);

  return (
    <div className="settings-page notebooks-page">
      <header className="settings-header">
        <p className="eyebrow">Research across your library</p>
        <h1>Notebooks</h1>
        <p>Gather articles on one subject, then ask questions across all of them and turn them into briefings, study guides, and audio overviews. Every answer cites the articles it came from.</p>
      </header>
      <UpgradeNote access={studio.access.ask} feature="Notebook questions and documents" />
      <form action={createNotebook} className="notebook-create">
        <input name="title" placeholder="A subject you are researching" aria-label="Notebook title" maxLength={200} required />
        <button className="primary-button"><Plus size={16} /> New notebook</button>
      </form>
      {notebooks.length ? (
        <ul className="notebook-grid">
          {notebooks.map((notebook) => (
            <li key={notebook.id}>
              <Link href={`/entries/notebooks/${notebook.id}`}>
                <BookOpen size={18} />
                <strong>{notebook.title}</strong>
                {notebook.description ? <span>{notebook.description}</span> : null}
                <small>{notebook._count.sources} {notebook._count.sources === 1 ? "source" : "sources"} · {notebook._count.artifacts} made · updated {notebook.updatedAt.toLocaleDateString("en", { dateStyle: "medium" })}</small>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="muted">No notebooks yet. Start one here, or add an article to a notebook from the reader&apos;s Assistant panel.</p>}
    </div>
  );
}
