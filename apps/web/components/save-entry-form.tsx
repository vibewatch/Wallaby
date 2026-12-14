"use client";

import { FileUp, Link2, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useId, useRef, useState, type DragEvent } from "react";

import { TagInput } from "@/components/tag-input";
import { addEntry } from "@/lib/actions";

type Props = {
  className?: string;
  defaultUrl?: string;
  defaultTags?: string;
  tagSuggestions?: string[];
  /** Used only if extraction cannot find a title, e.g. behind a paywall. */
  fallbackTitle?: string;
  autoFocus?: boolean;
};

/**
 * Extraction can take several seconds, so the form reports that it is working
 * and refuses a second submission meanwhile. A rejected address comes back as
 * an inline error with both fields still filled in.
 *
 * A PDF dropped on the form, or chosen with the file picker, is uploaded with
 * the form's tags instead. Uploads go to the JSON API, which takes files far
 * larger than a server action may.
 */
export function SaveEntryForm({ className, defaultUrl, defaultTags, tagSuggestions = [], fallbackTitle, autoFocus }: Props) {
  const [state, formAction, savingUrl] = useActionState(addEntry, null);
  const upload = usePdfUpload();
  const errorId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [dragging, setDragging] = useState(false);
  const url = state?.url ?? defaultUrl;
  const tags = state?.tags ?? defaultTags;
  const pending = savingUrl || upload.pending;
  const error = upload.error ?? state?.error;
  const send = (file: File | undefined) => {
    if (!file || pending) return;
    const tagValue = new FormData(formRef.current ?? undefined).get("tags");
    void upload.start(file, typeof tagValue === "string" ? tagValue : "");
  };
  const dragProps = {
    onDragOver: (event: DragEvent) => {
      if (![...event.dataTransfer.types].includes("Files")) return;
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (event: DragEvent) => {
      if (![...event.dataTransfer.types].includes("Files")) return;
      event.preventDefault();
      setDragging(false);
      send(event.dataTransfer.files[0]);
    },
  };
  return (
    <form ref={formRef} action={formAction} aria-busy={pending} className={`${className ?? ""}${dragging ? " dragging" : ""}`} {...dragProps}>
      {/* Not type="url": bare hosts such as example.com/story are accepted. */}
      <label className="url-field"><Link2 size={17} /><input
        type="text"
        inputMode="url"
        name="url"
        required
        autoComplete="url"
        autoFocus={autoFocus}
        placeholder="https://example.com/article"
        aria-label="Article URL"
        aria-invalid={state?.error ? true : undefined}
        aria-describedby={state?.error ? errorId : undefined}
        defaultValue={url}
        key={`url-${url ?? ""}`}
      /></label>
      <TagInput name="tags" placeholder="Tags, separated by commas" label="Tags" suggestions={tagSuggestions} defaultValue={tags} key={`tags-${tags ?? ""}`} />
      {fallbackTitle ? <input type="hidden" name="fallbackTitle" value={fallbackTitle} /> : null}
      <button className="primary-button" disabled={pending}>
        {savingUrl ? <><LoaderCircle size={14} className="spin" aria-hidden /> Saving…</> : "Save & extract"}
      </button>
      <label className="pdf-upload-field" aria-disabled={pending || undefined}>
        {upload.pending ? <LoaderCircle size={14} className="spin" aria-hidden /> : <FileUp size={14} aria-hidden />}
        <span>{upload.pending ? "Reading the PDF…" : <>Or drop a PDF here, or <u>choose one</u></>}</span>
        <input type="file" name="file" accept="application/pdf,.pdf" aria-label="Upload a PDF" disabled={pending} onChange={(event) => { send(event.target.files?.[0]); event.target.value = ""; }} />
      </label>
      {error ? <p className="form-error" id={errorId} role="alert">{error}</p> : null}
    </form>
  );
}

function usePdfUpload() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async (file: File, tags: string) => {
    if (file.type && file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
      setError("Only PDF files can be uploaded. To save a web page, paste its address.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const body = new FormData();
      body.set("file", file);
      if (tags.trim()) body.set("tags", tags);
      const response = await fetch("/api/entries", { method: "POST", body });
      const result = await response.json().catch(() => null) as { id?: string; error?: { message?: string } } | null;
      if (!response.ok || !result?.id) throw new Error(result?.error?.message ?? "The PDF could not be saved. Try again.");
      router.push(response.status === 201 ? `/entries/${result.id}` : `/entries/${result.id}?saved=existing`);
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The PDF could not be saved. Try again.");
      setPending(false);
    }
  };
  return { pending, error, start };
}
