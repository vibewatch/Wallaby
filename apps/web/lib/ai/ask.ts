import { db } from "@/lib/db";
import { availableFeatures } from "@/lib/ai/availability";
import { streamAnswer } from "@/lib/ai/claude";
import { askSystemPrompt } from "@/lib/ai/prompts";
import { citedSources, formatSources, loadSources } from "@/lib/ai/sources";
import { AiAccessError, assertEntitled, chargeCredits } from "@/lib/billing/entitlements";
import { featureCredits } from "@/lib/billing/plans";

/** Questions longer than this are pasted documents, not questions. */
export const maximumQuestionLength = 4_000;
/** Earlier turns sent with each question; older ones stay in the thread but drop out of context. */
const historyTurns = 20;

export type AskTarget = { entryId?: string | null; notebookId?: string | null };
export type CitedSource = { n: number; entryId: string; title: string };
export type AnswerMessage = { id: string; role: "assistant"; content: string; sources: CitedSource[]; createdAt: string };

export class AskRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AskRequestError";
  }
}

/** The reader's thread about an entry or notebook, oldest message first. */
export async function loadThread(userId: string, target: AskTarget) {
  const thread = await db.aiThread.findFirst({
    where: { userId, entryId: target.entryId || null, notebookId: target.notebookId || null },
    orderBy: { updatedAt: "desc" },
    include: { messages: { orderBy: { createdAt: "asc" }, take: 200 } },
  });
  return thread;
}

/**
 * Answers a question from the reader's own sources, streaming the text as it is written. The
 * question and answer are saved together, and charged, only when the answer completes.
 */
export async function askQuestion(userId: string, target: AskTarget, question: string, onText?: (text: string) => void): Promise<{ threadId: string; message: AnswerMessage }> {
  const trimmed = question.trim();
  if (!trimmed) throw new AskRequestError("Ask a question");
  if (trimmed.length > maximumQuestionLength) throw new AskRequestError(`Questions are limited to ${maximumQuestionLength.toLocaleString("en")} characters`);
  if (Boolean(target.entryId) === Boolean(target.notebookId)) throw new AskRequestError("Choose an article or a notebook");
  if (!availableFeatures().ask) throw new AiAccessError("unavailable", "Ask is not set up on this instance.", "ask");
  await assertEntitled(userId, "ask", featureCredits.ask);

  const { sources } = await loadSources(userId, target);
  if (!sources.length) throw new AskRequestError("Add an article to this notebook first");
  const thread = await loadThread(userId, target);
  const history = (thread?.messages ?? []).slice(-historyTurns * 2).map((message) => ({ role: message.role === "assistant" ? "assistant" as const : "user" as const, content: message.content }));

  const { text, usage } = await streamAnswer({ system: askSystemPrompt, sources: formatSources(sources), history, question: trimmed, onText });
  const cited = citedSources(text, sources);

  const saved = await db.$transaction(async (transaction) => {
    const current = thread ?? await transaction.aiThread.create({ data: { userId, entryId: target.entryId || null, notebookId: target.notebookId || null } });
    await transaction.aiMessage.create({ data: { threadId: current.id, role: "user", content: trimmed } });
    const answer = await transaction.aiMessage.create({ data: { threadId: current.id, role: "assistant", content: text, sources: cited } });
    await transaction.aiThread.update({ where: { id: current.id }, data: { updatedAt: new Date() } });
    return { threadId: current.id, answer };
  });
  await chargeCredits(userId, "ask", featureCredits.ask, usage);
  return { threadId: saved.threadId, message: { id: saved.answer.id, role: "assistant", content: text, sources: cited, createdAt: saved.answer.createdAt.toISOString() } };
}

/** Starts the conversation over; the sources stay. */
export async function clearThread(userId: string, target: AskTarget): Promise<void> {
  await db.aiThread.deleteMany({ where: { userId, entryId: target.entryId || null, notebookId: target.notebookId || null } });
}
