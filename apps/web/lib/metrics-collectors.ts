import { db } from "@/lib/db";
import { gauge, registry } from "@/lib/metrics";

const queued = gauge("wallaby_queue_items", "Background work waiting or running, by queue (imports, ai_artifacts) and status");
const oldest = gauge("wallaby_queue_oldest_seconds", "Age of the oldest item waiting, by queue: a stuck worker shows as a growing age");
const failedRecently = gauge("wallaby_queue_failed_last_hour", "Items that failed in the last hour, by queue");
const heartbeat = gauge("wallaby_worker_heartbeat_age_seconds", "Seconds since each worker host last wrote its heartbeat (written every 30 s)");
const reservations = gauge("wallaby_ai_calls_in_flight", "AI calls holding credits right now");
const failingFeeds = gauge("wallaby_feeds_failing", "Feed subscriptions whose last fetch failed");

/**
 * Gauges read from the database at each scrape, from indexed columns only: the queues the worker
 * drains, its heartbeat, AI calls in flight, failing feeds. Shared by the web app's and the
 * worker's metrics, so either can be scraped for them.
 */
export function collectDatabase(): void {
  registry.collect("database", async () => {
    const now = Date.now();
    const hourAgo = new Date(now - 60 * 60_000);
    const [imports, oldestImport, importsFailed, artifacts, oldestArtifact, artifactsFailed, beats, inFlight, feeds] = await Promise.all([
      db.importJob.groupBy({ by: ["status"], where: { status: { in: ["pending", "running"] } }, _count: { _all: true } }),
      db.importJob.findFirst({ where: { status: "pending" }, orderBy: { availableAt: "asc" }, select: { availableAt: true } }),
      db.importJob.count({ where: { status: "failed", updatedAt: { gt: hourAgo } } }),
      db.aiArtifact.groupBy({ by: ["status"], where: { status: { in: ["queued", "running"] } }, _count: { _all: true } }),
      db.aiArtifact.findFirst({ where: { status: "queued" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
      db.aiArtifact.count({ where: { status: "failed", updatedAt: { gt: hourAgo } } }),
      db.workerHeartbeat.findMany({ where: { beatAt: { gt: new Date(now - 24 * 60 * 60_000) } }, select: { id: true, beatAt: true } }),
      db.aiReservation.count({ where: { expiresAt: { gt: new Date(now) } } }),
      db.feedSubscription.count({ where: { failures: { gt: 0 } } }),
    ]);
    for (const status of ["pending", "running"]) queued.set({ queue: "imports", status }, imports.find((row) => row.status === status)?._count._all ?? 0);
    for (const status of ["queued", "running"]) queued.set({ queue: "ai_artifacts", status }, artifacts.find((row) => row.status === status)?._count._all ?? 0);
    oldest.set({ queue: "imports" }, oldestImport ? Math.max(0, (now - oldestImport.availableAt.getTime()) / 1000) : 0);
    oldest.set({ queue: "ai_artifacts" }, oldestArtifact ? Math.max(0, (now - oldestArtifact.createdAt.getTime()) / 1000) : 0);
    failedRecently.set({ queue: "imports" }, importsFailed);
    failedRecently.set({ queue: "ai_artifacts" }, artifactsFailed);
    heartbeat.reset();
    for (const beat of beats) heartbeat.set({ host: beat.id }, (now - beat.beatAt.getTime()) / 1000);
    reservations.set({}, inFlight);
    failingFeeds.set({}, feeds);
  });
}
