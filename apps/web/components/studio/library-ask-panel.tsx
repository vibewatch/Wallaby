"use client";

import { AskPanel, type AskTarget, type ChatMessage } from "@/components/studio/ask-panel";
import type { FeatureAccess } from "@/components/studio/upgrade-note";

/** A question that arrives in the address is asked once, then dropped from it so a reload does not ask (and charge) again. */
function dropQuestion() {
  const url = new URL(window.location.href);
  url.searchParams.delete("q");
  window.history.replaceState(null, "", url);
}

/** The library conversation on /entries/ask. */
export function LibraryAskPanel(props: { target: AskTarget; initialMessages: ChatMessage[]; access: FeatureAccess; initialQuestion?: string }) {
  return <AskPanel {...props} onAsked={dropQuestion} placeholder="Ask about anything you saved…" />;
}
