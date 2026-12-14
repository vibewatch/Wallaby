/**
 * Daily briefing settings and the clock arithmetic behind them. Pure, so the scheduler's idea of
 * "this reader's morning" can be tested without a database.
 */
import { z } from "zod";

export const briefingLengths = [5, 10, 15] as const;
export type BriefingLength = (typeof briefingLengths)[number];
export const maximumBriefingSources = 10;

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const briefingSourceSchema = z.object({
  kind: z.enum(["recent", "tag", "unread"]),
  tag: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(maximumBriefingSources).optional(),
}).strict().refine((source) => source.kind !== "tag" || Boolean(source.tag), { message: "Choose a tag", path: ["tag"] });

export type BriefingSource = z.infer<typeof briefingSourceSchema>;

export const briefingSchema = z.object({
  enabled: z.boolean(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM, 24-hour"),
  timezone: z.string().max(100).refine(isTimeZone, "Unknown time zone"),
  source: briefingSourceSchema,
  length: z.union([z.literal(5), z.literal(10), z.literal(15)]),
}).strict();

export type BriefingSettings = z.infer<typeof briefingSchema>;

type BriefingColumns = {
  briefingEnabled: boolean;
  briefingTime: string;
  briefingTimezone: string;
  briefingSource: unknown;
  briefingLength: number;
};

const defaultSource: BriefingSource = { kind: "recent" };

/** The settings as stored, with anything unreadable replaced by its default. */
export function readBriefing(row: BriefingColumns): BriefingSettings {
  const source = briefingSourceSchema.safeParse(row.briefingSource);
  return {
    enabled: row.briefingEnabled,
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(row.briefingTime) ? row.briefingTime : "07:00",
    timezone: isTimeZone(row.briefingTimezone) ? row.briefingTimezone : "UTC",
    source: source.success ? source.data : defaultSource,
    length: (briefingLengths as readonly number[]).includes(row.briefingLength) ? row.briefingLength as BriefingLength : 10,
  };
}

export function writeBriefing(settings: BriefingSettings) {
  return {
    briefingEnabled: settings.enabled,
    briefingTime: settings.time,
    briefingTimezone: settings.timezone,
    briefingSource: settings.source,
    briefingLength: settings.length,
  };
}

/** The local date ("YYYY-MM-DD") and time ("HH:MM") at `now` in a time zone. */
export function localDateTime(now: Date, timeZone: string): { date: string; time: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** Whether a reader's briefing time has passed today where they are; returns that local date. */
export function briefingDue(settings: Pick<BriefingSettings, "enabled" | "time" | "timezone">, now: Date): string | null {
  if (!settings.enabled) return null;
  const local = localDateTime(now, settings.timezone);
  return local.time >= settings.time ? local.date : null;
}
