"use client";

import { AudioLines, BookOpenCheck, ChevronDown, FileText, Image as ImageIcon, ListTree, Loader2, MessagesSquare, Milestone, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { ArtifactView, formatDuration, type ArtifactData } from "@/components/studio/artifact-view";
import { UpgradeNote, type FeatureAccess } from "@/components/studio/upgrade-note";
import { pollDelay, visibleDelay } from "@/lib/polling";

export type StudioKindOption = { kind: string; label: string; description: string; credits: number; feature: string; featureLabel: string; access: FeatureAccess };

const icons: Record<string, React.ComponentType<{ size?: number }>> = {
  briefing: FileText, study_guide: BookOpenCheck, faq: MessagesSquare, timeline: Milestone, mind_map: ListTree, audio_overview: AudioLines, illustration: ImageIcon,
};

/** Creates documents, audio overviews, and illustrations, and keeps the ones already made. */
export function StudioPanel({ target, options, initialArtifacts }: { target: { entryId?: string; notebookId?: string }; options: StudioKindOption[]; initialArtifacts: ArtifactData[] }) {
  const [artifacts, setArtifacts] = useState(initialArtifacts);
  // Several cards can be open, so a newly finished one never closes (and silences) another.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(initialArtifacts.filter((artifact) => artifact.status === "ready").slice(0, 1).map((artifact) => artifact.id)));
  const reveal = useCallback((id: string) => setOpen((current) => new Set(current).add(id)), []);
  const toggle = (id: string) => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const pending = artifacts.filter((artifact) => artifact.status === "queued" || artifact.status === "running").map((artifact) => artifact.id).join(",");

  const refresh = useCallback(async (ids: string[], signal: AbortSignal) => {
    const updates = await Promise.all(ids.map((id) => fetch(`/api/ai/artifacts/${id}`, { signal }).then((response) => (response.ok ? response.json() as Promise<ArtifactData> : null)).catch(() => null)));
    if (signal.aborted) return;
    setArtifacts((current) => current.map((artifact) => updates.find((update) => update?.id === artifact.id) ?? artifact));
    for (const update of updates) if (update?.status === "ready") reveal(update.id);
  }, [reveal]);

  // Work being made is checked soon at first, then less often, and not while the tab is hidden.
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    void (async () => {
      for (let attempt = 0; !controller.signal.aborted; attempt += 1) {
        await visibleDelay(pollDelay(attempt), controller.signal);
        await refresh(pending.split(","), controller.signal);
      }
    })().catch(() => undefined);
    return () => controller.abort();
  }, [pending, refresh]);

  async function create(kind: string) {
    setError(null);
    setStarting(kind);
    try {
      const response = await fetch("/api/ai/artifacts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, ...target }) });
      const body = await response.json().catch(() => null) as (ArtifactData & { error?: { message?: string } }) | null;
      if (!response.ok || !body?.id) throw new Error(body?.error?.message ?? `This could not be started (HTTP ${response.status})`);
      setArtifacts((current) => [body, ...current.filter((artifact) => artifact.id !== body.id)]);
      if (body.status === "ready") reveal(body.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "This could not be started");
    } finally {
      setStarting(null);
    }
  }

  async function remove(id: string) {
    const response = await fetch(`/api/ai/artifacts/${id}`, { method: "DELETE" });
    if (response.ok || response.status === 404) setArtifacts((current) => current.filter((artifact) => artifact.id !== id));
  }

  const busyKinds = new Set(artifacts.filter((artifact) => artifact.status === "queued" || artifact.status === "running").map((artifact) => artifact.kind));
  const blockedNotes = new Map<string, FeatureAccess>();
  for (const option of options) if (!option.access.available || !option.access.included) blockedNotes.set(option.featureLabel, option.access);

  return (
    <section className="studio-panel" aria-label="Studio">
      <div className="studio-grid">
        {options.map((option) => {
          const Icon = icons[option.kind] ?? FileText;
          const blocked = !option.access.available || !option.access.included;
          const working = busyKinds.has(option.kind) || starting === option.kind;
          return (
            <button type="button" key={option.kind} className="studio-tile" disabled={blocked || working} onClick={() => void create(option.kind)} title={option.description}>
              <span className="studio-tile-icon">{working ? <Loader2 size={17} className="spin" /> : <Icon size={17} />}</span>
              <span><strong>{option.label}</strong><small>{working ? "Working…" : `${option.credits} credits`}</small></span>
            </button>
          );
        })}
      </div>
      {[...blockedNotes].map(([feature, access]) => <UpgradeNote key={feature} access={access} feature={feature} />)}
      {error ? <p className="studio-error" role="alert">{error}</p> : null}
      <div className="artifact-list">
        {artifacts.map((artifact) => {
          const label = options.find((option) => option.kind === artifact.kind)?.label ?? artifact.kind.replace("_", " ");
          const working = artifact.status === "queued" || artifact.status === "running";
          const expanded = open.has(artifact.id);
          return (
            <article key={artifact.id} className={`artifact-card ${artifact.status}`}>
              <header>
                <button type="button" className="artifact-toggle" onClick={() => toggle(artifact.id)} aria-expanded={expanded} disabled={working}>
                  <span><small>{label}{artifact.durationMs ? ` · ${formatDuration(artifact.durationMs)}` : ""}</small><strong>{working ? (artifact.kind === "audio_overview" ? "Writing the conversation…" : artifact.kind === "illustration" ? "Drawing…" : "Writing…") : artifact.status === "failed" ? "Could not be made" : artifact.title}</strong></span>
                  {working ? <Loader2 size={16} className="spin" /> : <ChevronDown size={16} className={expanded ? "rotated" : ""} />}
                </button>
                {!working ? <button type="button" className="artifact-delete" onClick={() => void remove(artifact.id)} aria-label={`Delete ${label}`}><Trash2 size={14} /></button> : null}
              </header>
              {expanded || artifact.status === "failed" ? <ArtifactView artifact={artifact} /> : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
