"use client";

import { ArrowUp, MessageCircleQuestion, RotateCcw } from "lucide-react";
import Link from "@/components/link";
import { memo, useEffect, useRef, useState, useTransition } from "react";

import { CitedText, sourceHref, type SourceRef } from "@/components/studio/cited-text";
import { UpgradeNote, type FeatureAccess } from "@/components/studio/upgrade-note";
import { useToast } from "@/components/toast";
import { scrollBehavior } from "@/lib/motion";
import { clearConversation } from "@/lib/studio-actions";

export type ChatMessage = { id: string; role: "user" | "assistant"; content: string; sources: SourceRef[] };

/** What the conversation is about; a library question can be limited to a tag (by label) and a save date (YYYY-MM-DD). */
export type AskTarget = { entryId?: string; notebookId?: string; library?: { tag?: string; since?: string } };

type Props = {
  target: AskTarget;
  initialMessages: ChatMessage[];
  access: FeatureAccess;
  suggestions?: string[];
  placeholder?: string;
  /** Asked once as soon as the panel opens, as when the reader arrives from the search box. */
  initialQuestion?: string;
  onAsked?: () => void;
};

/** The articles an answer cites, once each, linking to the first cited paragraph. */
function CitedArticles({ sources }: { sources: SourceRef[] }) {
  const articles = [...new Map(sources.map((source) => [source.entryId, source] as const)).values()];
  if (!articles.length) return null;
  return (
    <ol className="ask-sources" aria-label="Sources">
      {articles.map((source) => <li key={source.entryId}><Link href={sourceHref(source)}>{source.title}</Link></li>)}
    </ol>
  );
}

/**
 * The conversation so far. It changes only when a message is added, so the answers already given
 * are not parsed and drawn again with each frame of a streaming answer or each key typed.
 */
const Messages = memo(function Messages({ messages, library }: { messages: ChatMessage[]; library: boolean }) {
  return messages.map((message) => (
    <div key={message.id} className={`ask-message ${message.role}`}>
      {message.role === "assistant" ? <CitedText text={message.content} sources={message.sources} /> : <p>{message.content}</p>}
      {message.role === "assistant" && library ? <CitedArticles sources={message.sources} /> : null}
    </div>
  ));
});

/** Grounded chat: answers stream in, then arrive with links to the sources they cite. */
export function AskPanel({ target, initialMessages, access, suggestions = [], placeholder = "Ask about this…", initialQuestion, onAsked }: Props) {
  const [messages, setMessages] = useState(initialMessages);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clearing, startClearing] = useTransition();
  const busy = streaming !== null;
  const listRef = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const blocked = !access.available || !access.included;

  const scrollToEnd = () => requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: scrollBehavior() }));
  // While an answer streams in, its text is drawn and scrolled to once a frame, not on every piece.
  const frame = useRef(0);

  const asked = useRef(false);
  useEffect(() => {
    if (!initialQuestion || asked.current || blocked) return;
    asked.current = true;
    onAsked?.();
    void ask(initialQuestion);
    // Only the first question that arrives with the page is asked automatically.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      const show = () => {
        if (frame.current) return;
        frame.current = requestAnimationFrame(() => {
          frame.current = 0;
          setStreaming(written);
          listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "instant" as ScrollBehavior });
        });
      };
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
          if (event.type === "delta" && event.text) { written += event.text; show(); }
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
      cancelAnimationFrame(frame.current);
      frame.current = 0;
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
            <p>Answers come only from {target.library ? "the articles in your library" : target.notebookId ? "this notebook's sources" : "this article"}, with numbered links to where they come from.</p>
          </div>
        ) : null}
        <Messages messages={messages} library={Boolean(target.library)} />
        {busy ? <div className="ask-message assistant streaming">{streaming ? <CitedText text={streaming} /> : <p className="ask-thinking"><span /><span /><span /></p>}</div> : null}
      </div>
      {error ? <p className="studio-error" role="alert">{error}</p> : null}
      {blocked ? <UpgradeNote access={access} feature={target.library ? "Asking your library" : "Ask"} /> : (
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
