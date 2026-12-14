import { db } from "@/lib/db";

/**
 * The per-user switch for product metrics (`usageMetrics`, on by default). Kept apart from the
 * other preferences so the metrics code and the preferences endpoint share one definition.
 */
export async function usageMetricsEnabled(userId: string): Promise<boolean> {
  const preference = await db.userPreference.findUnique({ where: { userId }, select: { usageMetrics: true } });
  return preference?.usageMetrics ?? true;
}

/** Turning metrics off also deletes the events already recorded for the user. */
export async function setUsageMetrics(userId: string, usageMetrics: boolean): Promise<void> {
  await db.userPreference.upsert({ where: { userId }, create: { userId, usageMetrics }, update: { usageMetrics } });
  if (!usageMetrics) await db.usageEvent.deleteMany({ where: { userId } });
}
