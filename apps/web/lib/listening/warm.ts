/**
 * Makes speech plans for queued articles before anyone listens, in the worker, so the first
 * request for a long article is answered from the cache instead of waiting on eSpeak-NG.
 */
import { onDeviceVoiceInstalled } from "@/lib/ai/availability";
import { planState } from "@/lib/billing/entitlements";
import { db } from "@/lib/db";
import { warmEntryPlan } from "@/lib/listening/speech-plans";

const intervalMs = 10_000;

/** Plans up to `limit` queued articles not warmed yet; returns how many were planned. */
export async function warmQueuedPlans(limit = 5): Promise<number> {
  if (!onDeviceVoiceInstalled()) return 0;
  const items = await db.listenQueueItem.findMany({
    where: { warmedAt: null, entryId: { not: null } },
    orderBy: { addedAt: "asc" },
    take: limit,
    select: { id: true, userId: true, entryId: true },
  });
  let planned = 0;
  for (const item of items) {
    try {
      // Only readers whose plan has the natural voice ever ask for plans.
      if ((await planState(item.userId)).plan.features.includes("narration") && await warmEntryPlan(item.entryId!)) planned += 1;
    } catch (error) {
      console.error(JSON.stringify({ level: "error", event: "speech.warm_failed", service: "wallaby", errorType: error instanceof Error ? error.name : "UnknownError", timestamp: new Date().toISOString() }));
    }
    await db.listenQueueItem.updateMany({ where: { id: item.id }, data: { warmedAt: new Date() } });
  }
  return planned;
}

/** The worker's warming loop, until stopped; with `once`, what is queued now. */
export async function runSpeechWarmer({ once = false, signal }: { once?: boolean; signal?: AbortSignal } = {}): Promise<number> {
  let planned = 0;
  while (!signal?.aborted) {
    const batch = await warmQueuedPlans();
    planned += batch;
    if (batch) continue;
    if (once) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, intervalMs);
      signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  return planned;
}
