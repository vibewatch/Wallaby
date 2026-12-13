"use client";

import { ArrowUp, MessageCircleQuestion, RotateCcw } from "lucide-react";
import { useRef, useState, useTransition } from "react";

import { CitedText, type SourceRef } from "@/components/studio/cited-text";
import { UpgradeNote, type FeatureAccess } from "@/components/studio/upgrade-note";
import { useToast } from "@/components/toast";
import { clearConversation } from "@/lib/studio-actions";

export type ChatMessage = { id: string; role: "user" | "assistant"; content: string; sources: SourceRef[] };

type Props = {
  target: { entryId?: string; notebookId?: string };
  initialMessages: ChatMessage[];
  access: FeatureAccess;
  suggestions?: string[];
  placeholder?: string;
};

/** Grounded chat: answers stream in, then arrive with links to the sources they cite. */
export function AskPanel({ target, initialMessages, access, suggestions = [], placeholder = "Ask about this…" }: Props) {
  const [messages, setMessages] = useState(initialMessages);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clearing, startClearing] = useTransition();
  const busy = streaming !== null;
  const listRef = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const blocked = !access.available || !access.included;

  const scrollToEnd = () => requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }));

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    setError(null);
    setDraft("");
    setMessages((current) => [...current, { id: `pending-${Date.now()}`, role: "user", content: text, sources: [] }]);
    setStreaming("");
    scrollToEnd();
    try {
      const response = await fetch("/api/ai/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...target, question: text }) });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? `The assistant could not answer (HTTP ${response.status})`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let written = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (!line.trim()) continue;
          const event = JSON.parse(line) as { type: string; text?: string; message?: ChatMessage | string };
          if (event.type === "delta" && event.text) { written += event.text; setStreaming(written); scrollToEnd(); }
          else if (event.type === "done" && event.message && typeof event.message === "object") {
            const answer = event.message;
            setMessages((current) => [...current, answer]);
          } else if (event.type === "error") throw new Error(typeof event.message === "string" ? event.message : "The assistant could not answer");
        }
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The assistant could not answer");
      setMessages((current) => current.filter((message) => !message.id.startsWith("pending-") || message.content !== text));
      setDraft(text);
    } finally {
      setStreaming(null);
      scrollToEnd();
    }
  }

  return (
    <section className="ask-panel" aria-label="Ask">
      <div className="ask-messages" ref={listRef} aria-live="polite">
        {!messages.length && !busy ? (
          <div className="ask-empty">
            <MessageCircleQuestion size={20} />
            <p>Answers come only from {target.notebookId ? "this notebook's sources" : "this article"}, with numbered links to where they come from.</p>
          </div>
        ) : null}
        {messages.map((message) => (
          <div key={message.id} className={`ask-message ${message.role}`}>
            {message.role === "assistant" ? <CitedText text={message.content} sources={message.sources} /> : <p>{message.content}</p>}
          </div>
        ))}
        {busy ? <div className="ask-message assistant streaming">{streaming ? <CitedText text={streaming} /> : <p className="ask-thinking"><span /><span /><span /></p>}</div> : null}
      </div>
      {error ? <p className="studio-error" role="alert">{error}</p> : null}
      {blocked ? <UpgradeNote access={access} feature="Ask" /> : (
        <>
          {!messages.length && suggestions.length ? (
            <div className="ask-suggestions">{suggestions.slice(0, 3).map((suggestion) => <button type="button" key={suggestion} onClick={() => void ask(suggestion)} disabled={busy}>{suggestion}</button>)}</div>
          ) : null}
          <form className="ask-form" onSubmit={(event) => { event.preventDefault(); void ask(draft); }}>
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void ask(draft); } }}
              placeholder={placeholder}
              rows={2}
              maxLength={4_000}
              aria-label="Your question"
            />
            <button className="ask-send" disabled={busy || !draft.trim()} aria-label="Ask"><ArrowUp size={17} /></button>
          </form>
          {messages.length ? (
            <button type="button" className="ask-reset" disabled={busy || clearing} onClick={() => startClearing(async () => { toast(await clearConversation(target)); setMessages([]); })}>
              <RotateCcw size={13} /> New conversation
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}
