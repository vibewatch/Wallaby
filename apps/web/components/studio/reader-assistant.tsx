"use client";

import { Highlighter, Loader2, NotebookPen, RefreshCw, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ActionForm } from "@/components/action-form";
import { AskPanel, type ChatMessage } from "@/components/studio/ask-panel";
import { ArtifactView, type ArtifactData } from "@/components/studio/artifact-view";
import { StudioPanel, type StudioKindOption } from "@/components/studio/studio-panel";
import { UpgradeNote, type FeatureAccess } from "@/components/studio/upgrade-note";
import { waitForArtifact } from "@/lib/polling";
import { addEntryToNotebook } from "@/lib/studio-actions";

type Tab = "notes" | "assistant";
const tabKey = "wallaby:reader-panel";

type Props = {
  entryId: string;
  notes: React.ReactNode;
  noteCount: number;
  summary: ArtifactData | null;
  summaryAccess: FeatureAccess;
  summaryCredits: number;
  askAccess: FeatureAccess;
  messages: ChatMessage[];
  studioOptions: StudioKindOption[];
  artifacts: ArtifactData[];
  notebooks: { id: string; title: string }[];
};

/** The reader's side panel: notes, or the assistant that summarizes, answers, and makes things from the article. */
export function ReaderAssistant({ entryId, notes, noteCount, summary: initialSummary, summaryAccess, summaryCredits, askAccess, messages, studioOptions, artifacts, notebooks }: Props) {
  const [tab, setTab] = useState<Tab>("notes");
  const [summary, setSummary] = useState(initialSummary);
  const [summarizing, setSummarizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Checks on a summary being made stop when the reader leaves the article.
  const unmounted = useRef<AbortController>(null);
  useEffect(() => {
    const controller = new AbortController();
    unmounted.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const saved = window.localStorage.getItem(tabKey);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the remembered tab is only known in the browser
    if (saved === "assistant") setTab("assistant");
  }, []);

  function choose(next: Tab) {
    setTab(next);
    window.localStorage.setItem(tabKey, next);
  }

  /** Arrow keys, Home, and End move between the tabs, as in the WAI-ARIA tabs pattern. */
  function onTabKey(event: React.KeyboardEvent<HTMLDivElement>) {
    const order: Tab[] = ["notes", "assistant"];
    const index = order.indexOf(tab);
    const next = event.key === "ArrowRight" ? order[(index + 1) % order.length]
      : event.key === "ArrowLeft" ? order[(index + order.length - 1) % order.length]
        : event.key === "Home" ? order[0] : event.key === "End" ? order[order.length - 1] : null;
    if (!next) return;
    event.preventDefault();
    choose(next);
    document.getElementById(`reader-tab-${next}`)?.focus();
  }

  async function summarize(regenerate = false) {
    setSummarizing(true);
    setError(null);
    try {
      const response = await fetch(regenerate ? "/api/ai/artifacts" : `/api/entries/${entryId}/summary`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: regenerate ? JSON.stringify({ kind: "summary", entryId, regenerate: true }) : undefined,
      });
      let body = await response.json().catch(() => null) as (ArtifactData & { error?: { message?: string } }) | null;
      if (!response.ok || !body?.id) throw new Error(body?.error?.message ?? `The summary could not be made (HTTP ${response.status})`);
      // A new summary is made in the background; wait for it.
      body = await waitForArtifact(body, { budgetMs: 120_000, signal: unmounted.current?.signal });
      if (body?.status === "failed") throw new Error(body.error ?? "The summary could not be made");
      setSummary(body);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The summary could not be made");
    } finally {
      setSummarizing(false);
    }
  }

  const summaryBlocked = !summaryAccess.available || !summaryAccess.included;
  const questions = (summary?.content as { questions?: string[] } | null)?.questions ?? [];

  return (
    <aside className={`annotations-panel reader-panel ${tab === "assistant" ? "assistant-active" : ""}`}>
      <div className="reader-panel-tabs" role="tablist" aria-label="Reader panel" onKeyDown={onTabKey}>
        <button type="button" role="tab" id="reader-tab-notes" aria-controls="reader-panel-notes" aria-selected={tab === "notes"} tabIndex={tab === "notes" ? 0 : -1} className={tab === "notes" ? "active" : ""} onClick={() => choose("notes")}><Highlighter size={15} aria-hidden /> Notes <small>{noteCount}</small></button>
        <button type="button" role="tab" id="reader-tab-assistant" aria-controls="reader-panel-assistant" aria-selected={tab === "assistant"} tabIndex={tab === "assistant" ? 0 : -1} className={tab === "assistant" ? "active" : ""} onClick={() => choose("assistant")}><Sparkles size={15} aria-hidden /> Assistant</button>
      </div>
      <div role="tabpanel" id="reader-panel-notes" aria-labelledby="reader-tab-notes" hidden={tab !== "notes"}>{notes}</div>
      <div role="tabpanel" id="reader-panel-assistant" aria-labelledby="reader-tab-assistant" hidden={tab !== "assistant"} className="assistant-panel">
        <section className="assistant-section">
          <h2>Summary</h2>
          {summary?.status === "ready" ? (
            <>
              <ArtifactView artifact={summary} />
              <button type="button" className="text-button" onClick={() => void summarize(true)} disabled={summarizing || summaryBlocked}>
                {summarizing ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Summarize again · {summaryCredits} credits
              </button>
            </>
          ) : summaryBlocked ? <UpgradeNote access={summaryAccess} feature="Summaries" /> : (
            <button type="button" className="secondary-button assistant-action" onClick={() => void summarize()} disabled={summarizing}>
              {summarizing ? <><Loader2 size={15} className="spin" /> Reading the article…</> : <><Sparkles size={15} /> Summarize · {summaryCredits} credits</>}
            </button>
          )}
          {error ? <p className="studio-error" role="alert">{error}</p> : null}
        </section>

        <section className="assistant-section">
          <h2>Ask this article</h2>
          <AskPanel target={{ entryId }} initialMessages={messages} access={askAccess} suggestions={questions} placeholder="Ask about this article…" />
        </section>

        <section className="assistant-section">
          <h2>Studio</h2>
          <StudioPanel target={{ entryId }} options={studioOptions} initialArtifacts={artifacts} />
        </section>

        <section className="assistant-section">
          <h2><NotebookPen size={15} /> Notebook</h2>
          <p className="studio-note">Collect articles in a notebook to ask questions and make documents across all of them.</p>
          <ActionForm action={addEntryToNotebook.bind(null, entryId)} className="notebook-picker">
            <select name="notebookId" aria-label="Notebook" defaultValue={notebooks[0]?.id ?? "new"}>
              {notebooks.map((notebook) => <option key={notebook.id} value={notebook.id}>{notebook.title}</option>)}
              <option value="new">New notebook…</option>
            </select>
            <button className="secondary-button">Add</button>
          </ActionForm>
        </section>
      </div>
    </aside>
  );
}
