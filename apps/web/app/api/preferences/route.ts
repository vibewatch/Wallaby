import { z } from "zod";

import { invalidRequest, readJson } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { normalizeLanguage, translationLanguagePreference } from "@/lib/translation-language";

const select = { language: true, translationLanguage: true } as const;

const patch = z.object({
  translationLanguage: z.string().max(35).refine((value) => normalizeLanguage(value) !== null, { message: "Use a language tag such as zh-CN, es, or ja" }),
}).partial().strict();

/** The reader's app preferences that clients other than the web settings page need. */
export async function GET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const preference = await db.userPreference.findUnique({ where: { userId }, select });
  return Response.json(translationLanguagePreference(preference));
}

/** Changes any subset of the preferences; answers with all of them. */
export async function PATCH(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = patch.safeParse(json.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const data = parsed.data.translationLanguage === undefined ? {} : { translationLanguage: normalizeLanguage(parsed.data.translationLanguage) };
  const preference = await db.userPreference.upsert({ where: { userId }, create: { userId, ...data }, update: data, select });
  return Response.json(translationLanguagePreference(preference));
}
