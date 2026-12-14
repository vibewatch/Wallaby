"use client";

import { ListPlus } from "lucide-react";
import { useState } from "react";

import { naturalVoiceSpeaks, useOptionalListening } from "@/components/listening/listening-provider";
import { useToast } from "@/components/toast";

/** Adds an article (or an audio overview) to the end of the listen queue. */
export function QueueButton({ entryId, artifactId, language = null, title, iconOnly = false }: { entryId?: string; artifactId?: string; language?: string | null; title: string; iconOnly?: boolean }) {
  const toast = useToast();
  const listening = useOptionalListening();
  const [busy, setBusy] = useState(false);

  async function add() {
    setBusy(true);
    try {
      const response = await fetch("/api/listen-queue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(entryId ? { entryId } : { artifactId }) });
      if (!response.ok) { toast({ message: "This could not be added to your listen queue.", tone: "danger" }); return; }
      listening?.queueChanged();
      const already = response.status === 200;
      const foreign = entryId && !naturalVoiceSpeaks(language);
      toast({
        message: `${already ? "Already in your listen queue." : "Added to your listen queue."}${foreign ? " It isn't in English or Chinese, so the natural voice can't read it: your browser's voice will, or skip it." : ""}`,
        tone: "success",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" onClick={add} disabled={busy} className={iconOnly ? undefined : "listen-button quiet"} aria-label={`Add to queue: ${title}`} title="Add to queue">
      <ListPlus size={iconOnly ? 17 : 14} />{iconOnly ? null : " Add to queue"}
    </button>
  );
}
