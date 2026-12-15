import { db } from "@/lib/db";
import { availableFeatures } from "@/lib/ai/availability";
import { retrieveLibraryParagraphs, type LibraryScope } from "@/lib/ai/library";
import { streamAnswer } from "@/lib/ai/llm";
import { askSystemPrompt, librarySystemPrompt } from "@/lib/ai/prompts";
import { citedSources, formatSources, loadSources, SourceNotFoundError, type CitedSource, type Source } from "@/lib/ai/sources";
import { AiAccessError, chargeCredits, reserveAiCall } from "@/lib/billing/entitlements";
import { featureCredits } from "@/lib/billing/plans";

export type { CitedSource } from "@/lib/ai/sources";

/** Questions longer than this are pasted documents, not questions. */
export const maximumQuestionLength = 4_000;
/** Earlier turns sent with each question; older ones stay in the thread but drop out of context. */
const historyTurns = 20;

/** What a conversation is about: one article, one notebook, or the library (optionally one tag, saved since a date). */
export type AskTarget = { entryId?: string | null; notebookId?: string | null; library?: LibraryScope | null };
export type AnswerMessage = { id: string; role: "assistant"; content: string; sources: CitedSource[]; createdAt: string };
export type ThreadMessage = { id: string; role: "user" | "assistant"; content: string; sources: CitedSource[]; createdAt: string };

export class AskRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AskRequestError";
  }
}

/** The columns that identify a target's thread. A library thread has no entry or notebook, and is kept per tag. */
function threadKey(target: AskTarget) {
  return { entryId: target.entryId || null, notebookId: target.notebookId || null, libraryTag: target.library ? target.library.tag?.trim() || null : null };
}

/** The reader's thread about a target (a given one, or the latest), oldest message first. */
export async function loadThread(userId: string, target: AskTarget, threadId?: string | null) {
  const thread = await db.aiThread.findFirst({
    where: { userId, ...threadKey(target), ...(threadId ? { id: threadId } : {}) },
    orderBy: { updatedAt: "desc" },
    include: { messages: { orderBy: { createdAt: "asc" }, take: 200 } },
  });
  return thread;
}

/** Stored citations, including ones saved before citations carried a paragraph. */
function storedSources(value: unknown): CitedSource[] {
  if (!Array.isArray(value)) return [];
  return value.map((source: { n: number; entryId: string; title: string; paragraph?: number | null; page?: number | null }) => ({ n: source.n, entryId: source.entryId, title: source.title, paragraph: source.paragraph ?? null, ...(source.page ? { page: source.page } : {}) }));
}

/** A thread for clients: its id (null before the first question) and its messages, oldest first. */
export async function threadMessages(userId: string, target: AskTarget): Promise<{ threadId: string | null; messages: ThreadMessage[] }> {
  const thread = await loadThread(userId, target);
  return {
    threadId: thread?.id ?? null,
    messages: (thread?.messages ?? []).map((message) => ({
      id: message.id,
      role: message.role === "user" ? "user" as const : "assistant" as const,
      content: message.content,
      sources: storedSources(message.sources),
      createdAt: message.createdAt.toISOString(),
    })),
  };
}

function targetCount(target: AskTarget): number {
  return [target.entryId, target.notebookId, target.library].filter(Boolean).length;
}

/** What the reader is told, without asking the model, when the library holds nothing on the question. */
function nothingFoundAnswer(scope: LibraryScope): string {
  const where = [scope.tag?.trim() ? ` tagged “${scope.tag.trim()}”` : "", scope.since ? ` saved since ${scope.since.toISOString().slice(0, 10)}` : ""].join("");
  return `I couldn't find anything about this in the articles${where} in your library, so I can't answer from them. Try other words, or ask across more of your library.`;
}

/** The library's best paragraphs as numbered sources, one paragraph each. */
async function librarySources(userId: string, question: string, scope: LibraryScope): Promise<Source[]> {
  const paragraphs = await retrieveLibraryParagraphs(userId, question, scope);
  return paragraphs.map((item, index) => ({ n: index + 1, entryId: item.entryId, title: item.title, url: item.url, domain: item.domain, paragraphs: [item.text], paragraph: item.paragraph, page: item.page }));
}

/**
 * Answers a question from the reader's own sources, streaming the text as it is written. The
 * question and answer are saved together, and charged, only when the answer completes. Asking
 * the library first retrieves its most relevant paragraphs; when there are none it says so
 * without calling the model, and without charging.
 */
export async function askQuestion(userId: string, target: AskTarget, question: string, onText?: (text: string) => void, options: { threadId?: string | null } = {}): Promise<{ threadId: string; message: AnswerMessage }> {
  const trimmed = question.trim();
  if (!trimmed) throw new AskRequestError("Ask a question");
  if (trimmed.length > maximumQuestionLength) throw new AskRequestError(`Questions are limited to ${maximumQuestionLength.toLocaleString("en")} characters`);
  if (targetCount(target) !== 1) throw new AskRequestError("Choose an article, a notebook, or your library");
  const feature = target.library ? "library_ask" : "ask";
  if (!availableFeatures()[feature]) throw new AiAccessError("unavailable", `${target.library ? "Asking your library is" : "Ask is"} not set up on this instance.`, feature);
  // Holds a place among the reader's AI calls in flight, and the credits, until it is charged or fails.
  const reservation = await reserveAiCall(userId, feature, featureCredits[feature]);
  try {
    return await answerQuestion(userId, target, trimmed, feature, onText, options);
  } finally {
    await reservation.release();
  }
}

async function answerQuestion(userId: string, target: AskTarget, trimmed: string, feature: "ask" | "library_ask", onText: ((text: string) => void) | undefined, options: { threadId?: string | null }): Promise<{ threadId: string; message: AnswerMessage }> {
  const thread = await loadThread(userId, target, options.threadId);
  if (options.threadId && !thread) throw new SourceNotFoundError("thread");
  const sources = target.library ? await librarySources(userId, trimmed, target.library) : (await loadSources(userId, target)).sources;
  if (!sources.length && !target.library) throw new AskRequestError("Add an article to this notebook first");

  let text: string;
  let usage: { input: number; output: number } | null = null;
  if (sources.length) {
    // A library thread's earlier answers cite sources retrieved for earlier questions; their numbers mean nothing now.
    const history = (thread?.messages ?? []).slice(-historyTurns * 2).map((message) => ({
      role: message.role === "assistant" ? "assistant" as const : "user" as const,
      content: target.library && message.role === "assistant" ? message.content.replace(/\s?\[\d{1,3}(?:\s*,\s*\d{1,3})*\]/g, "") : message.content,
    }));
    ({ text, usage } = await streamAnswer({ feature: target.library ? "library" : "ask", system: target.library ? librarySystemPrompt : askSystemPrompt, sources: formatSources(sources), history, question: trimmed, onText }));
  } else {
    text = nothingFoundAnswer(target.library!);
    onText?.(text);
  }
  const cited = citedSources(text, sources);

  const saved = await db.$transaction(async (transaction) => {
    const current = thread ?? await transaction.aiThread.create({ data: { userId, ...threadKey(target) } });
    await transaction.aiMessage.create({ data: { threadId: current.id, role: "user", content: trimmed } });
    const answer = await transaction.aiMessage.create({ data: { threadId: current.id, role: "assistant", content: text, sources: cited } });
    await transaction.aiThread.update({ where: { id: current.id }, data: { updatedAt: new Date() } });
    return { threadId: current.id, answer };
  });
  if (usage) await chargeCredits(userId, feature, featureCredits[feature], usage);
  return { threadId: saved.threadId, message: { id: saved.answer.id, role: "assistant", content: text, sources: cited, createdAt: saved.answer.createdAt.toISOString() } };
}

/** Starts the conversation over; the sources stay. */
export async function clearThread(userId: string, target: AskTarget): Promise<void> {
  await db.aiThread.deleteMany({ where: { userId, ...threadKey(target) } });
}
