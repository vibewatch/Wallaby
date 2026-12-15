import { db } from "@/lib/db";
import { latestHeartbeat } from "@/lib/worker-heartbeat";

/**
 * What the background worker has to do and what went wrong, for the administration page: counts
 * by state for each kind of work, the oldest waiting item, the worker's last heartbeat, and the
 * latest failures with the error each one stored.
 */

/** Failures counted, and listed, from this far back. */
export const failureWindowMs = 7 * 86_400_000;
const recentFailureCount = 20;

export type WorkCounts = { kind: string; label: string; queued: number; running: number; failed: number; note?: string };
export type WorkFailure = { kind: string; label: string; id: string; username: string; at: Date; error: string };
export type BackgroundWorkReport = {
  now: Date;
  counts: WorkCounts[];
  oldestQueuedAt: Date | null;
  heartbeat: { at: Date; startedAt: Date; version: string; host: string } | null;
  failures: WorkFailure[];
};

export async function backgroundWorkReport(now = new Date()): Promise<BackgroundWorkReport> {
  const since = new Date(now.getTime() - failureWindowMs);
  const recent = { updatedAt: { gte: since } };
  const user = { select: { username: true } } as const;
  const [
    importsQueued, importsRunning, importsFailed, oldestImport,
    artifactsQueued, artifactsRunning, artifactsFailed, oldestArtifact,
    feedsDue, feedsFailing, inboxesDue, inboxesFailing,
    briefingsQueued, briefingsRunning, briefingsFailed,
    heartbeat,
    failedImports, failedArtifacts, failingFeeds, failingInboxes, failedBriefings,
  ] = await Promise.all([
    db.importJobItem.count({ where: { status: "pending" } }),
    db.importJobItem.count({ where: { status: "processing" } }),
    db.importJobItem.count({ where: { status: "failed", ...recent } }),
    db.importJobItem.findFirst({ where: { status: "pending" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    db.aiArtifact.count({ where: { status: "queued" } }),
    db.aiArtifact.count({ where: { status: "running" } }),
    db.aiArtifact.count({ where: { status: "failed", ...recent } }),
    db.aiArtifact.findFirst({ where: { status: "queued" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    db.feedSubscription.count({ where: { nextCheckAt: { lte: now } } }),
    db.feedSubscription.count({ where: { failures: { gt: 0 } } }),
    db.newsletterInbox.count({ where: { nextCheckAt: { lte: now } } }),
    db.newsletterInbox.count({ where: { failures: { gt: 0 } } }),
    db.briefing.count({ where: { status: "queued" } }),
    db.briefing.count({ where: { status: "running" } }),
    db.briefing.count({ where: { status: "failed", ...recent } }),
    latestHeartbeat(),
    db.importJobItem.findMany({ where: { status: "failed", ...recent }, orderBy: { updatedAt: "desc" }, take: recentFailureCount, select: { id: true, updatedAt: true, error: true, job: { select: { user } } } }),
    db.aiArtifact.findMany({ where: { status: "failed", ...recent }, orderBy: { updatedAt: "desc" }, take: recentFailureCount, select: { id: true, kind: true, updatedAt: true, error: true, user } }),
    db.feedSubscription.findMany({ where: { failures: { gt: 0 }, error: { not: null } }, orderBy: { updatedAt: "desc" }, take: recentFailureCount, select: { id: true, updatedAt: true, error: true, user } }),
    db.newsletterInbox.findMany({ where: { failures: { gt: 0 }, error: { not: null } }, orderBy: { updatedAt: "desc" }, take: recentFailureCount, select: { id: true, updatedAt: true, error: true, user } }),
    db.briefing.findMany({ where: { status: "failed", ...recent }, orderBy: { updatedAt: "desc" }, take: recentFailureCount, select: { id: true, updatedAt: true, reason: true, user } }),
  ]);
  const failures: WorkFailure[] = [
    ...failedImports.map((item) => ({ kind: "import", label: "Import", id: item.id, username: item.job.user.username, at: item.updatedAt, error: item.error ?? "No error was stored" })),
    ...failedArtifacts.map((item) => ({ kind: "artifact", label: `Studio: ${item.kind.replace(/_/g, " ")}`, id: item.id, username: item.user.username, at: item.updatedAt, error: item.error ?? "No error was stored" })),
    ...failingFeeds.map((item) => ({ kind: "feed", label: "Feed", id: item.id, username: item.user.username, at: item.updatedAt, error: item.error! })),
    ...failingInboxes.map((item) => ({ kind: "newsletter", label: "Newsletters", id: item.id, username: item.user.username, at: item.updatedAt, error: item.error! })),
    ...failedBriefings.map((item) => ({ kind: "briefing", label: "Briefing", id: item.id, username: item.user.username, at: item.updatedAt, error: item.reason ?? "No reason was stored" })),
  ].sort((left, right) => right.at.getTime() - left.at.getTime()).slice(0, recentFailureCount);
  const oldest = [oldestImport?.createdAt, oldestArtifact?.createdAt].filter((date): date is Date => Boolean(date)).sort((left, right) => left.getTime() - right.getTime())[0] ?? null;
  return {
    now,
    counts: [
      { kind: "import", label: "Imports", queued: importsQueued, running: importsRunning, failed: importsFailed },
      { kind: "artifact", label: "Studio items", queued: artifactsQueued, running: artifactsRunning, failed: artifactsFailed },
      { kind: "feed", label: "Feeds", queued: feedsDue, running: 0, failed: feedsFailing, note: "Queued is due for a check; failed is failing now" },
      { kind: "newsletter", label: "Newsletter mailboxes", queued: inboxesDue, running: 0, failed: inboxesFailing, note: "Queued is due for a check; failed is failing now" },
      { kind: "briefing", label: "Briefings", queued: briefingsQueued, running: briefingsRunning, failed: briefingsFailed },
    ],
    oldestQueuedAt: oldest,
    heartbeat: heartbeat ? { at: heartbeat.beatAt, startedAt: heartbeat.startedAt, version: heartbeat.version, host: heartbeat.id } : null,
    failures,
  };
}
