/**
 * Highlight review: a few old highlights come back each day, with simple spaced repetition. A
 * highlight is first due a week after it was made; "remembered" moves it up the ladder of
 * intervals (1, 3, 7, 21, 60 days), "again" brings it back tomorrow. The day's list holds the
 * highlights due now, oldest due first, up to the reader's number a day, counting those already
 * reviewed that local day (in the briefing's time zone).
 */
import type { Annotation, UserPreference } from "@prisma/client";
import { z } from "zod";

import { parseAnchors } from "@/lib/annotation-anchors";
import { localDateTime } from "@/lib/briefing-settings";
import { db } from "@/lib/db";
import { serializeAnnotation } from "@/lib/entry-serializer";

const dayMs = 86_400_000;
/** Days between reviews, in order; "remembered" moves to the next. */
export const reviewLadder = [1, 3, 7, 21, 60] as const;
export const firstReviewDelayDays = 7;
export const maximumReviewsPerDay = 10;

export type ReviewResult = "remembered" | "again";

export const reviewSettingsSchema = z.object({
  enabled: z.boolean(),
  perDay: z.number().int().min(1).max(maximumReviewsPerDay),
  /** The daily briefing closes with one or two of the day's highlights. */
  inBriefing: z.boolean(),
}).strict();

export type ReviewSettings = z.infer<typeof reviewSettingsSchema>;

export function readReview(row: Pick<UserPreference, "reviewEnabled" | "reviewPerDay" | "reviewInBriefing">): ReviewSettings {
  return { enabled: row.reviewEnabled, perDay: row.reviewPerDay, inBriefing: row.reviewInBriefing };
}

export function writeReview(settings: ReviewSettings) {
  return { reviewEnabled: settings.enabled, reviewPerDay: settings.perDay, reviewInBriefing: settings.inBriefing };
}

/** When a highlight is next due, and at what interval, after the reader's answer. */
export function nextReview(interval: number, result: ReviewResult, now: Date): { reviewInterval: number; reviewDueAt: Date } {
  const days = result === "again" ? reviewLadder[0] : reviewLadder.find((step) => step > Math.max(interval, reviewLadder[0])) ?? reviewLadder[reviewLadder.length - 1];
  return { reviewInterval: days, reviewDueAt: new Date(now.getTime() + days * dayMs) };
}

const dueAt = (annotation: Pick<Annotation, "reviewDueAt" | "createdAt">) => annotation.reviewDueAt ?? new Date(annotation.createdAt.getTime() + firstReviewDelayDays * dayMs);

type ReviewEntry = { id: string; title: string; url: string; domainName: string | null };

export function serializeReviewItem(annotation: Annotation & { entry: ReviewEntry }) {
  const anchors = parseAnchors(annotation.anchors);
  return {
    annotation: { ...serializeAnnotation(annotation), reviewInterval: annotation.reviewInterval, reviewDueAt: dueAt(annotation).toISOString() },
    entry: { id: annotation.entry.id, title: annotation.entry.title, url: annotation.entry.url, domain: annotation.entry.domainName },
    /** The readable paragraph the highlight starts in, to open the article there. */
    paragraph: anchors[0]?.paragraph ?? null,
  };
}

export type ReviewItem = ReturnType<typeof serializeReviewItem>;

/** How many highlights the reader reviewed on their local date. */
async function reviewedToday(userId: string, timeZone: string, now: Date): Promise<number> {
  const today = localDateTime(now, timeZone).date;
  const recent = await db.annotation.findMany({ where: { userId, reviewedAt: { gte: new Date(now.getTime() - 2 * dayMs) } }, select: { reviewedAt: true } });
  return recent.filter(({ reviewedAt }) => reviewedAt && localDateTime(reviewedAt, timeZone).date === today).length;
}

/** The day's review: due highlights, oldest due first, up to what is left of the reader's number for the day. */
export async function dailyReview(userId: string, now = new Date()) {
  const preference = await db.userPreference.upsert({ where: { userId }, create: { userId }, update: {} });
  const settings = readReview(preference);
  if (!settings.enabled) return { enabled: false, perDay: settings.perDay, reviewed: 0, items: [] as ReviewItem[] };
  const reviewed = await reviewedToday(userId, preference.briefingTimezone, now);
  const left = Math.max(0, settings.perDay - reviewed);
  const due = left ? await dueHighlights(userId, left, now) : [];
  return { enabled: true, perDay: settings.perDay, reviewed, items: due };
}

/** Highlights due now, oldest due first: scheduled ones by their date, never-reviewed ones a week after they were made. */
export async function dueHighlights(userId: string, limit: number, now = new Date()): Promise<ReviewItem[]> {
  const include = { entry: { select: { id: true, title: true, url: true, domainName: true } } };
  const [scheduled, fresh] = await Promise.all([
    db.annotation.findMany({ where: { userId, quote: { not: "" }, reviewDueAt: { lte: now } }, include, orderBy: [{ reviewDueAt: "asc" }, { id: "asc" }], take: limit }),
    db.annotation.findMany({ where: { userId, quote: { not: "" }, reviewDueAt: null, createdAt: { lte: new Date(now.getTime() - firstReviewDelayDays * dayMs) } }, include, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: limit }),
  ]);
  return [...scheduled, ...fresh].sort((a, b) => dueAt(a).getTime() - dueAt(b).getTime()).slice(0, limit).map(serializeReviewItem);
}

export class ReviewNotFoundError extends Error {
  constructor() {
    super("That highlight was not found.");
    this.name = "ReviewNotFoundError";
  }
}

/** Records the reader's answer for one of their highlights and schedules it. */
export async function recordReview(userId: string, annotationId: string, result: ReviewResult, now = new Date()) {
  const annotation = await db.annotation.findFirst({ where: { id: annotationId, userId }, select: { reviewInterval: true, updatedAt: true } });
  if (!annotation) throw new ReviewNotFoundError();
  const next = nextReview(annotation.reviewInterval, result, now);
  // Reviewing isn't editing: keep `updatedAt`, so note-taking sync doesn't rewrite the highlight.
  const updated = await db.annotation.update({ where: { id: annotationId }, data: { ...next, reviewedAt: now, updatedAt: annotation.updatedAt } });
  return { id: updated.id, reviewInterval: updated.reviewInterval, reviewDueAt: dueAt(updated).toISOString() };
}

/** One or two of the day's highlights for the briefing to close with, when the reader asked for it. */
export async function briefingHighlights(userId: string, now = new Date()): Promise<{ quote: string; title: string }[]> {
  const preference = await db.userPreference.findUnique({ where: { userId } });
  if (!preference || !preference.reviewEnabled || !preference.reviewInBriefing) return [];
  return (await dueHighlights(userId, 2, now)).map((item) => ({ quote: item.annotation.quote.slice(0, 600), title: item.entry.title }));
}
