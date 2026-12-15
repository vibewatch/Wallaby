"use client";

import { Languages, Loader2 } from "lucide-react";
import Link from "@/components/link";
import { useEffect, useMemo, useRef, useState } from "react";

import type { FeatureAccess } from "@/components/studio/upgrade-note";
import { readableBlocks } from "@/lib/ai/blocks";
import { waitForArtifact } from "@/lib/polling";

type Translation = { id: string; status: string; error: string | null; content: unknown };

const enabledKey = "wallaby:parallel";

function paragraphsOf(translation: Translation | null): string[] | null {
  const content = translation?.status === "ready" ? translation.content as { paragraphs?: unknown } | null : null;
  return Array.isArray(content?.paragraphs) ? content.paragraphs.filter((item): item is string => typeof item === "string") : null;
}

/**
 * Puts each translated paragraph under its original. The translation is drawn from a data
 * attribute by CSS, so the article's own text, its highlights, and the read-aloud offsets are not
 * touched; the paragraph being read aloud is highlighted with its translation. The article HTML is
 * re-rendered when highlights change, so the attributes are put back whenever that happens.
 */
function useParallelParagraphs(paragraphs: string[] | null) {
  useEffect(() => {
    const root = document.querySelector(".reader-article .article-content");
    if (!root || !paragraphs) return;
    const apply = () => {
      readableBlocks(root).forEach((block, index) => {
        if (paragraphs[index]) block.setAttribute("data-translation", paragraphs[index]);
      });
    };
    root.classList.add("parallel-mode");
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(root, { childList: true });
    return () => {
      observer.disconnect();
      root.classList.remove("parallel-mode");
      root.querySelectorAll("[data-translation]").forEach((block) => block.removeAttribute("data-translation"));
    };
  }, [paragraphs]);
}

/** The reader's "Parallel" switch: makes the translation (once, for its credits) and shows it under the article's paragraphs. */
export function ParallelTranslation({ entryId, language, languageLabel, credits, access, initial }: {
  entryId: string;
  language: string;
  languageLabel: string;
  credits: number;
  access: FeatureAccess;
  initial: Translation | null;
}) {
  const [translation, setTranslation] = useState<Translation | null>(initial);
  const [enabled, setEnabled] = useState(false);
  const [working, setWorking] = useState(initial?.status === "queued" || initial?.status === "running");
  const [error, setError] = useState<string | null>(initial?.status === "failed" ? initial.error : null);
  const paragraphs = paragraphsOf(translation);
  useParallelParagraphs(enabled ? paragraphs : null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the remembered choice is only known in the browser
    if (window.localStorage.getItem(enabledKey) === "on") setEnabled(true);
  }, []);

  function choose(next: boolean) {
    setEnabled(next);
    window.localStorage.setItem(enabledKey, next ? "on" : "off");
  }

  // Checks stop when the reader leaves the article.
  const unmounted = useRef<AbortController>(null);
  useEffect(() => {
    const controller = new AbortController();
    unmounted.current = controller;
    return () => controller.abort();
  }, []);

  const waitFor = (current: Translation) => waitForArtifact(current, { budgetMs: 300_000, signal: unmounted.current?.signal });

  // A translation that was already being made when the page opened. Each server render of the page
  // (starring, tagging) passes a new object; the checks go on rather than start over.
  const initialKey = initial ? `${initial.id}:${initial.status}` : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the same translation by id and status
  const opened = useMemo(() => initial, [initialKey]);
  useEffect(() => {
    if (!opened || (opened.status !== "queued" && opened.status !== "running")) return;
    const controller = new AbortController();
    void waitForArtifact(opened, { budgetMs: 300_000, signal: controller.signal }).then((done) => {
      setTranslation(done);
      setWorking(false);
      if (done.status === "failed") setError(done.error ?? "The translation could not be made");
    }, () => undefined);
    return () => controller.abort();
  }, [opened]);

  async function translate() {
    setWorking(true);
    setError(null);
    try {
      const response = await fetch("/api/ai/artifacts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "translation", entryId, language }) });
      const body = await response.json().catch(() => null) as (Translation & { error?: { message?: string } }) | null;
      if (!response.ok || !body?.id) throw new Error(body?.error?.message ?? `The translation could not be made (HTTP ${response.status})`);
      const done = await waitFor(body);
      if (done.status !== "ready") throw new Error(done.error ?? "The translation could not be made");
      setTranslation(done);
      choose(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The translation could not be made");
    } finally {
      setWorking(false);
    }
  }

  const blocked = !access.available || !access.included;
  if (!access.available && !paragraphs) return null;
  return (
    <span className="parallel-translation">
      {paragraphs ? (
        <button type="button" className={`listen-button ${enabled ? "active" : ""}`} aria-pressed={enabled} onClick={() => choose(!enabled)} title={`Show the ${languageLabel} translation under each paragraph`}>
          <Languages size={15} /> Parallel · {languageLabel}
        </button>
      ) : working ? (
        <button type="button" className="listen-button" disabled><Loader2 size={15} className="spin" /> Translating…</button>
      ) : blocked ? (
        <Link className="listen-button" href="/entries/plans" title={`Parallel translations come with Wallaby ${access.planName}`}>
          <Languages size={15} /> Translate
        </Link>
      ) : (
        <button type="button" className="listen-button" onClick={() => void translate()} title={`Translate this article into ${languageLabel}, paragraph by paragraph`}>
          <Languages size={15} /> Translate into {languageLabel} · {credits} credits
        </button>
      )}
      {error ? <small className="studio-error" role="alert">{error}</small> : null}
    </span>
  );
}
