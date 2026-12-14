/**
 * The reader's preferences as the API sees them (`GET`/`PATCH /api/preferences`). Each field is
 * one entry in `fields`: how to validate a change, how to read it from the stored row, and how to
 * write it back, so adding a preference is one line here (plus its column).
 */
import type { Prisma, UserPreference } from "@prisma/client";
import { z } from "zod";

import { briefingSchema, readBriefing, writeBriefing } from "@/lib/briefing-settings";
import { db } from "@/lib/db";

type Field<T, P> = {
  /** Validates the value a `PATCH` sends. */
  patch: z.ZodType<P>;
  read: (row: UserPreference) => T;
  write: (value: P, current: T) => Prisma.UserPreferenceUpdateInput;
};

const field = <T, P>(definition: Field<T, P>) => definition;

/** A preference stored as-is in one column. */
function column<K extends keyof UserPreference>(name: K, schema: z.ZodType<UserPreference[K]>) {
  return field({ patch: schema, read: (row) => row[name], write: (value) => ({ [name]: value }) });
}

const fields = {
  autoArchiveListened: column("autoArchiveListened", z.boolean()),
  // A partial change is merged into the current settings.
  briefing: field({ patch: briefingSchema.partial(), read: readBriefing, write: (value, current) => writeBriefing({ ...current, ...value }) }),
};

type Fields = typeof fields;
export type Preferences = { [K in keyof Fields]: ReturnType<Fields[K]["read"]> };

export const preferencesPatch = z.object(Object.fromEntries(Object.entries(fields).map(([name, definition]) => [name, definition.patch.optional()])) as Record<keyof Fields, z.ZodOptional<z.ZodType<unknown>>>).strict();

export function readPreferences(row: UserPreference): Preferences {
  return Object.fromEntries(Object.entries(fields).map(([name, definition]) => [name, definition.read(row)])) as Preferences;
}

async function preferenceRow(userId: string): Promise<UserPreference> {
  return db.userPreference.upsert({ where: { userId }, create: { userId }, update: {} });
}

export async function loadPreferences(userId: string): Promise<Preferences> {
  return readPreferences(await preferenceRow(userId));
}

/** Applies a validated patch (`preferencesPatch`) and returns every preference. */
export async function updatePreferences(userId: string, patch: Partial<Record<keyof Fields, unknown>>): Promise<Preferences> {
  const row = await preferenceRow(userId);
  const current = readPreferences(row);
  let data: Prisma.UserPreferenceUpdateInput = {};
  for (const [name, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const definition = fields[name as keyof Fields] as Field<unknown, unknown>;
    data = { ...data, ...definition.write(value, current[name as keyof Fields]) };
  }
  if (!Object.keys(data).length) return current;
  return readPreferences(await db.userPreference.update({ where: { userId }, data }));
}
