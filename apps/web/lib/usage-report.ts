import { db } from "@/lib/db";
import { usageRetentionDays } from "@/lib/usage";

/**
 * Daily totals of usage events and the administrator's weekly report built from them. Totals are
 * across all readers (no per-user rows), so they can outlive the 90 days of raw events.
 */

const dayMs = 24 * 60 * 60 * 1_000;
/** A save counts as used when it is opened or listened to within this long. */
const engagementWindowMs = 7 * dayMs;
/** Days recomputed on every run: a week of late engagement for saves, plus today. */
const reaggregateDays = 8;

const savedEngagedKind = "saved_engaged";

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function startOfDay(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

type RawEvent = { userId: string; kind: string; entryId: string | null; feature: string | null; value: number; createdAt: Date };

/**
 * Recomputes the daily totals from raw events, from a little before the last aggregated day
 * through today, and returns how many days it wrote. Idempotent; the maintenance job runs it
 * before raw events expire, and the admin page runs it to include today.
 */
export async function aggregateUsage({ now = new Date() }: { now?: Date } = {}): Promise<number> {
  const latest = await db.usageDay.findFirst({ orderBy: { day: "desc" }, select: { day: true } });
  const oldestKept = startOfDay(dayOf(new Date(now.getTime() - (usageRetentionDays - 1) * dayMs)));
  let start = latest ? new Date(startOfDay(latest.day).getTime() - reaggregateDays * dayMs) : (await db.usageEvent.findFirst({ orderBy: { createdAt: "asc" }, select: { createdAt: true } }))?.createdAt;
  if (!start) return 0;
  // Never rewrite a day whose raw events may already be gone.
  if (start < oldestKept) start = oldestKept;
  start = startOfDay(dayOf(start));

  const events: RawEvent[] = await db.usageEvent.findMany({
    where: { createdAt: { gte: start, lte: now } },
    select: { userId: true, kind: true, entryId: true, feature: true, value: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  const consumed = new Map<string, Date[]>();
  for (const event of events) {
    if (!event.entryId || !["opened", "listen_seconds", "listen_completed"].includes(event.kind)) continue;
    const key = `${event.userId}:${event.entryId}`;
    consumed.set(key, [...(consumed.get(key) ?? []), event.createdAt]);
  }

  type Totals = { events: number; users: Set<string>; entries: Set<string>; value: number };
  const totals = new Map<string, Totals>();
  const add = (day: string, kind: string, feature: string, event: RawEvent) => {
    const key = JSON.stringify([day, kind, feature]);
    const total = totals.get(key) ?? { events: 0, users: new Set(), entries: new Set(), value: 0 };
    total.events++;
    total.users.add(event.userId);
    if (event.entryId) total.entries.add(`${event.userId}:${event.entryId}`);
    total.value += event.value;
    totals.set(key, total);
  };
  for (const event of events) {
    const day = dayOf(event.createdAt);
    add(day, event.kind, event.feature ?? "", event);
    if (event.kind === "saved" && event.entryId) {
      const until = event.createdAt.getTime() + engagementWindowMs;
      const times = consumed.get(`${event.userId}:${event.entryId}`) ?? [];
      if (times.some((time) => time >= event.createdAt && time.getTime() <= until)) add(day, savedEngagedKind, "", event);
    }
  }

  const days: string[] = [];
  for (let time = start.getTime(); time <= now.getTime(); time += dayMs) days.push(dayOf(new Date(time)));
  const rows = [...totals].map(([key, total]) => {
    const [day, kind, feature] = JSON.parse(key) as [string, string, string];
    return { day, kind, feature, events: total.events, users: total.users.size, entries: total.entries.size, value: total.value };
  });
  await db.$transaction([
    db.usageDay.deleteMany({ where: { day: { in: days } } }),
    db.usageDay.createMany({ data: rows }),
  ]);
  return days.length;
}

/** Raw events older than the retention period; their days were aggregated while they were recent. */
export function expiredUsageEvents(now: Date) {
  return { createdAt: { lt: new Date(now.getTime() - usageRetentionDays * dayMs) } };
}

export type UsageWeek = {
  /** The Monday the week starts on, `YYYY-MM-DD` (UTC). */
  week: string;
  listeningMinutes: number;
  /** Articles listened to the last paragraph, of articles listened to; null without listening. */
  completionRate: number | null;
  saves: number;
  /** Saves opened or listened to within 7 days, of the week's saves. */
  savesUsedRate: number | null;
  /** Readers who opened their daily briefing, of readers who received one, summed over days. */
  briefingOpenRate: number | null;
  upgrades: number;
};

export type UsageReport = { weeks: UsageWeek[]; upgradeFeatures: { feature: string | null; upgrades: number }[] };

function weekOf(day: string): string {
  const date = startOfDay(day);
  return dayOf(new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * dayMs));
}

function rate(part: number, whole: number): number | null {
  return whole ? Math.min(1, part / whole) : null;
}

/** The last `weeks` weeks (oldest first, the current one last) and what upgrades followed. */
export async function usageReport({ now = new Date(), weeks = 12 }: { now?: Date; weeks?: number } = {}): Promise<UsageReport> {
  const currentWeek = weekOf(dayOf(now));
  const first = dayOf(new Date(startOfDay(currentWeek).getTime() - (weeks - 1) * 7 * dayMs));
  const rows = await db.usageDay.findMany({ where: { day: { gte: first } } });
  const buckets = new Map<string, Record<string, { events: number; users: number; entries: number; value: number }>>();
  for (let index = 0; index < weeks; index++) buckets.set(dayOf(new Date(startOfDay(first).getTime() + index * 7 * dayMs)), {});
  const upgradeFeatures = new Map<string, number>();
  for (const row of rows) {
    const bucket = buckets.get(weekOf(row.day));
    if (!bucket) continue;
    const total = bucket[row.kind] ??= { events: 0, users: 0, entries: 0, value: 0 };
    total.events += row.events;
    total.users += row.users;
    total.entries += row.entries;
    total.value += row.value;
    if (row.kind === "upgraded") upgradeFeatures.set(row.feature, (upgradeFeatures.get(row.feature) ?? 0) + row.events);
  }
  const zero = { events: 0, users: 0, entries: 0, value: 0 };
  return {
    weeks: [...buckets].map(([week, kinds]) => {
      const total = (kind: string) => kinds[kind] ?? zero;
      return {
        week,
        listeningMinutes: Math.round(total("listen_seconds").value / 60),
        completionRate: rate(total("listen_completed").entries, total("listen_seconds").entries),
        saves: total("saved").events,
        savesUsedRate: rate(total(savedEngagedKind).events, total("saved").events),
        briefingOpenRate: rate(total("briefing_opened").users, total("briefing_ready").users),
        upgrades: total("upgraded").events,
      };
    }),
    upgradeFeatures: [...upgradeFeatures].map(([feature, upgrades]) => ({ feature: feature || null, upgrades })).sort((left, right) => right.upgrades - left.upgrades),
  };
}

export type AiTokenDay = { day: string; feature: string; calls: number; inputTokens: number; outputTokens: number; credits: number };

/**
 * AI calls charged per day (UTC) and feature over the last `days` days, newest day first, with
 * their input and output tokens as the provider counted them. From `AiUsage`, across readers.
 */
export async function aiTokenReport({ now = new Date(), days = 14 }: { now?: Date; days?: number } = {}): Promise<AiTokenDay[]> {
  const since = startOfDay(dayOf(new Date(now.getTime() - (days - 1) * dayMs)));
  const rows = await db.aiUsage.findMany({ where: { createdAt: { gte: since, lte: now } }, select: { feature: true, credits: true, inputTokens: true, outputTokens: true, createdAt: true } });
  const totals = new Map<string, AiTokenDay>();
  for (const row of rows) {
    const day = dayOf(row.createdAt);
    const key = `${day}|${row.feature}`;
    const total = totals.get(key) ?? { day, feature: row.feature, calls: 0, inputTokens: 0, outputTokens: 0, credits: 0 };
    total.calls += 1;
    total.inputTokens += row.inputTokens;
    total.outputTokens += row.outputTokens;
    total.credits += row.credits;
    totals.set(key, total);
  }
  return [...totals.values()].sort((left, right) => right.day.localeCompare(left.day) || left.feature.localeCompare(right.feature));
}
