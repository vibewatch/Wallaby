import { z } from "zod";

import { db } from "@/lib/db";
import { usageMetricsEnabled } from "@/lib/usage-preferences";

/**
 * Product metrics without a third party: what a reader did, never what they read. An event is a
 * kind, an optional entry id, an optional plan feature key, and a number; no titles, URLs, text,
 * or devices. Events stay 90 days, then only the daily totals in `UsageDay` remain.
 */
export const usageKinds = [
  "saved", "opened", "listen_seconds", "listen_completed", "studio_feature_used",
  "briefing_ready", "briefing_opened", "upgraded",
] as const;
export type UsageKind = (typeof usageKinds)[number];

/** Kinds apps and the web reader may send; the rest are recorded by the server where they happen. */
export const clientUsageKinds = ["listen_seconds", "listen_completed", "opened", "saved", "studio_feature_used", "briefing_opened"] as const;

export const usageRetentionDays = 90;

/** Reopening the same article within this window (a refresh, a highlight saved) is one open. An entry is saved once. */
const openedDedupeMs = 30 * 60 * 1_000;

export const usageEventsInput = z.object({
  events: z.array(z.object({
    kind: z.enum(clientUsageKinds),
    entryId: z.string().min(1).max(100).optional(),
    /** A plan feature key such as "summary"; only for studio_feature_used. */
    feature: z.string().regex(/^[a-z_]{1,40}$/).optional(),
    /** Seconds for listen_seconds (at most an hour per event); 0 for a refused studio_feature_used; otherwise 1. */
    value: z.number().finite().min(0).max(3_600).optional(),
  }).strict()).min(1).max(50),
}).strict();

export type UsageEventInput = { kind: UsageKind; entryId?: string | null; feature?: string | null; value?: number };

/**
 * Records events for a user unless they turned metrics off. Entry ids that are not the user's are
 * dropped, so the table never points at someone else's article. Never throws: metrics must not
 * break the action they describe.
 */
export async function recordUsage(userId: string, events: UsageEventInput[], now = new Date()): Promise<number> {
  try {
    if (!events.length || !(await usageMetricsEnabled(userId))) return 0;
    const entryIds = [...new Set(events.flatMap(({ entryId }) => entryId ? [entryId] : []))];
    const owned = new Set(entryIds.length ? (await db.entry.findMany({ where: { userId, id: { in: entryIds } }, select: { id: true } })).map(({ id }) => id) : []);
    const seen = new Set(entryIds.length && events.some(({ kind }) => kind === "opened" || kind === "saved")
      ? (await db.usageEvent.findMany({
        where: { userId, entryId: { in: entryIds }, OR: [{ kind: "saved" }, { kind: "opened", createdAt: { gt: new Date(now.getTime() - openedDedupeMs) } }] },
        select: { kind: true, entryId: true },
      })).map(({ kind, entryId }) => `${kind}:${entryId}`)
      : []);
    const rows = events.flatMap(({ kind, entryId, feature, value }) => {
      const entry = entryId && owned.has(entryId) ? entryId : null;
      if (kind === "opened" || kind === "saved") {
        if (!entry || seen.has(`${kind}:${entry}`)) return [];
        seen.add(`${kind}:${entry}`);
      }
      if ((kind === "listen_seconds" || kind === "listen_completed") && !entry) return [];
      if (kind === "listen_seconds" && !value) return [];
      return [{ userId, kind, entryId: entry, feature: kind === "studio_feature_used" || kind === "upgraded" ? feature ?? null : null, value: kind === "listen_seconds" ? value! : kind === "studio_feature_used" ? value ?? 1 : 1, createdAt: now }];
    });
    if (rows.length) await db.usageEvent.createMany({ data: rows });
    return rows.length;
  } catch (error) {
    console.error(JSON.stringify({ level: "error", event: "usage.record_failed", errorType: error instanceof Error ? error.name : "UnknownError" }));
    return 0;
  }
}

export function recordUsageEvent(userId: string, kind: UsageKind, details: Omit<UsageEventInput, "kind"> = {}): Promise<number> {
  return recordUsage(userId, [{ kind, ...details }]);
}

/**
 * A move from the free plan to a paid one, labelled with the last Studio feature the reader used
 * or tried before it (blocked attempts count: on the free plan that is all there is).
 */
export async function recordUpgrade(userId: string, previousPlan: string | null | undefined, plan: string): Promise<void> {
  if ((previousPlan ?? "free") !== "free" || plan === "free") return;
  try {
    const last = await db.usageEvent.findFirst({ where: { userId, kind: "studio_feature_used" }, orderBy: { createdAt: "desc" }, select: { feature: true } });
    await recordUsageEvent(userId, "upgraded", { feature: last?.feature ?? null });
  } catch {
    // Metrics never block billing.
  }
}
