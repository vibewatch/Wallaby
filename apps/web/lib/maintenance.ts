import { expiredAiReservations } from "@/lib/billing/entitlements";
import { db } from "@/lib/db";
import { aggregateUsage, expiredUsageEvents } from "@/lib/usage-report";

/**
 * Deletes rows that can no longer be used: expired sign-in, two-factor, reset,
 * and API credentials, stale throttle counters, the per-item payloads of
 * imports that finished long ago, and usage events older than 90 days (added
 * to the daily usage totals first). Job summaries are kept, so the
 * import history stays visible. Every rule only removes records that the app
 * already rejects, so pruning never changes behaviour; it only bounds growth.
 */

const throttleRetentionMs = 24 * 60 * 60 * 1_000;
const defaultImportRetentionDays = 30;

export type PruneCounts = Record<string, number>;

type Rule = { count: () => Promise<number>; remove: () => Promise<{ count: number }> };

export async function pruneExpiredRecords({ now = new Date(), dryRun = false, importRetentionDays = defaultImportRetentionDays }: { now?: Date; dryRun?: boolean; importRetentionDays?: number } = {}): Promise<PruneCounts> {
  const expires = { expires: { lt: now } };
  const expiresAt = { expiresAt: { lt: now } };
  const throttles = { updatedAt: { lt: new Date(now.getTime() - throttleRetentionMs) }, OR: [{ blockedUntil: null }, { blockedUntil: { lt: now } }] };
  const usageEvents = expiredUsageEvents(now);
  const aiReservations = expiredAiReservations(now);
  const importItems = { job: { status: { in: ["completed", "failed"] }, completedAt: { lt: new Date(now.getTime() - importRetentionDays * 24 * 60 * 60 * 1_000) } } };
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
  };
  // Totals first, so no event leaves before it has been counted.
  if (!dryRun) await aggregateUsage({ now });
  const counts: PruneCounts = {};
  for (const [name, rule] of Object.entries(rules)) {
    counts[name] = dryRun ? await rule.count() : (await rule.remove()).count;
  }
  return counts;
}
