import type { Prisma } from "@prisma/client";

import { expiredAiReservations } from "@/lib/billing/entitlements";
import { db } from "@/lib/db";
import { aggregateUsage, expiredUsageEvents } from "@/lib/usage-report";

/**
 * Deletes rows that can no longer be used: expired sign-in, two-factor, reset,
 * and API credentials, stale throttle counters, the per-item payloads of
 * imports that finished long ago, and usage events older than 90 days (added
 * to the daily usage totals first). Job summaries of the reader's own imports
 * are kept, so the import history stays visible. It also bounds what grows
 * with time alone: the summaries of the small imports feed checks queue,
 * failed Studio items, speech plans no one has read for 30 days (made again
 * when asked for), and the record of feed items seen more than 90 days ago
 * beyond the newest 500 of each feed that the feed no longer lists (so none is
 * imported again). Every rule only removes records that the app already
 * rejects, or no longer needs, so pruning never changes behaviour; it only
 * bounds growth.
 */

const day = 24 * 60 * 60 * 1_000;
const throttleRetentionMs = day;
const defaultImportRetentionDays = 30;
const retentionMs = { feedImports: 30 * day, failedArtifacts: 30 * day, speechPlans: 30 * day, feedItems: 90 * day } as const;
/** Each feed's newest seen items kept however old, so a feed that lists old items never imports them again. */
export const feedItemsKept = 500;

/** Items seen this long before a feed's latest fetched document are no longer listed by it. */
const feedItemListedMarginMs = 7 * day;

/**
 * Seen feed items older than the cutoff, beyond each subscription's newest `feedItemsKept`, and no
 * longer listed by the feed. A feed check refreshes the seen time (`createdAt`) of the items it
 * lists (at most daily), so everything in the latest document is within a day of the newest; a feed
 * answering "not modified" for months keeps them all.
 */
async function oldFeedItems(cutoff: Date): Promise<Prisma.FeedItemWhereInput[]> {
  const withOldItems = await db.feedItem.groupBy({ by: ["subscriptionId"], where: { createdAt: { lt: cutoff } }, _count: { _all: true } });
  const filters: Prisma.FeedItemWhereInput[] = [];
  for (const { subscriptionId } of withOldItems) {
    const kept = await db.feedItem.findFirst({ where: { subscriptionId }, orderBy: { createdAt: "desc" }, skip: feedItemsKept - 1, select: { createdAt: true } });
    if (!kept) continue;
    const newest = await db.feedItem.findFirst({ where: { subscriptionId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    const listed = (newest?.createdAt.getTime() ?? 0) - feedItemListedMarginMs;
    const before = new Date(Math.min(kept.createdAt.getTime(), cutoff.getTime(), listed));
    filters.push({ subscriptionId, createdAt: { lt: before } });
  }
  return filters;
}

export type PruneCounts = Record<string, number>;

type Rule = { count: () => Promise<number>; remove: () => Promise<{ count: number }> };

export async function pruneExpiredRecords({ now = new Date(), dryRun = false, importRetentionDays = defaultImportRetentionDays }: { now?: Date; dryRun?: boolean; importRetentionDays?: number } = {}): Promise<PruneCounts> {
  const expires = { expires: { lt: now } };
  const expiresAt = { expiresAt: { lt: now } };
  const throttles = { updatedAt: { lt: new Date(now.getTime() - throttleRetentionMs) }, OR: [{ blockedUntil: null }, { blockedUntil: { lt: now } }] };
  const usageEvents = expiredUsageEvents(now);
  const aiReservations = expiredAiReservations(now);
  const importItems = { job: { status: { in: ["completed", "failed"] }, completedAt: { lt: new Date(now.getTime() - importRetentionDays * 24 * 60 * 60 * 1_000) } } };
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const feedImports = { source: "feed", status: { in: ["completed", "failed"] }, completedAt: { lt: ago(retentionMs.feedImports) } };
  // Not one a briefing or a listening queue still points at.
  const failedArtifacts = { status: "failed", updatedAt: { lt: ago(retentionMs.failedArtifacts) }, queueItems: { none: {} }, briefings: { none: {} } };
  const speechPlans = { updatedAt: { lt: ago(retentionMs.speechPlans) } };
  const feedItems = async () => ({ OR: await oldFeedItems(ago(retentionMs.feedItems)) });
  const rules: Record<string, Rule> = {
    sessions: { count: () => db.session.count({ where: expires }), remove: () => db.session.deleteMany({ where: expires }) },
    verificationTokens: { count: () => db.verificationToken.count({ where: expires }), remove: () => db.verificationToken.deleteMany({ where: expires }) },
    signInGrants: { count: () => db.signInGrant.count({ where: expiresAt }), remove: () => db.signInGrant.deleteMany({ where: expiresAt }) },
    twoFactorChallenges: { count: () => db.twoFactorChallenge.count({ where: expiresAt }), remove: () => db.twoFactorChallenge.deleteMany({ where: expiresAt }) },
    twoFactorSetups: { count: () => db.twoFactorSetup.count({ where: expiresAt }), remove: () => db.twoFactorSetup.deleteMany({ where: expiresAt }) },
    trustedDevices: { count: () => db.trustedDevice.count({ where: expiresAt }), remove: () => db.trustedDevice.deleteMany({ where: expiresAt }) },
    apiTokens: { count: () => db.apiToken.count({ where: expiresAt }), remove: () => db.apiToken.deleteMany({ where: expiresAt }) },
    passwordResetTokens: { count: () => db.passwordResetToken.count({ where: expiresAt }), remove: () => db.passwordResetToken.deleteMany({ where: expiresAt }) },
    authThrottles: { count: () => db.authThrottle.count({ where: throttles }), remove: () => db.authThrottle.deleteMany({ where: throttles }) },
    importItems: { count: () => db.importJobItem.count({ where: importItems }), remove: () => db.importJobItem.deleteMany({ where: importItems }) },
    aiReservations: { count: () => db.aiReservation.count({ where: aiReservations }), remove: () => db.aiReservation.deleteMany({ where: aiReservations }) },
    usageEvents: { count: () => db.usageEvent.count({ where: usageEvents }), remove: () => db.usageEvent.deleteMany({ where: usageEvents }) },
    feedImports: { count: () => db.importJob.count({ where: feedImports }), remove: () => db.importJob.deleteMany({ where: feedImports }) },
    failedArtifacts: { count: () => db.aiArtifact.count({ where: failedArtifacts }), remove: () => db.aiArtifact.deleteMany({ where: failedArtifacts }) },
    speechPlans: { count: () => db.speechPlanCache.count({ where: speechPlans }), remove: () => db.speechPlanCache.deleteMany({ where: speechPlans }) },
    feedItems: {
      count: async () => { const where = await feedItems(); return where.OR.length ? db.feedItem.count({ where }) : 0; },
      remove: async () => { const where = await feedItems(); return where.OR.length ? db.feedItem.deleteMany({ where }) : { count: 0 }; },
    },
  };
  // Totals first, so no event leaves before it has been counted.
  if (!dryRun) await aggregateUsage({ now });
  const counts: PruneCounts = {};
  for (const [name, rule] of Object.entries(rules)) {
    counts[name] = dryRun ? await rule.count() : (await rule.remove()).count;
  }
  return counts;
}
