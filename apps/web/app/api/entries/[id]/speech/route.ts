import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, apiRoute, notFound } from "@/lib/api";
import { onDeviceVoiceInstalled } from "@/lib/ai/availability";
import { aiErrorResponse } from "@/lib/ai/http";
import { AiAccessError, assertEntitled } from "@/lib/billing/entitlements";
import { db } from "@/lib/db";
import { articleText, matchesTag, maximumPlanBytes, planEntryParagraphs, speechPlanner, speechPlanTag } from "@/lib/listening/speech-plans";
import { speechLanguageOf } from "@/lib/ondevice-tts/speech-models";

const defaultCount = 4;
const maximumCount = 20;

function wholeNumber(value: string | null, fallback: number): number | null {
  if (value === null || value === "") return fallback;
  return /^\d{1,6}$/.test(value) ? Number(value) : null;
}

/**
 * Speech plans for an entry's paragraphs, for clients that run the natural voice on the device
 * themselves: model inputs and word-to-token alignment, but no audio. English articles are planned
 * for Paradee-8M, Chinese ones (`zh*`) for Kokoro v1.1-zh, whose files the response names in
 * `download` with their SHA-256. `?voice=af_heart,zf_001&from=0&count=4`, or `?all=1` for the whole
 * article. Plans are cached, and the ETag lets a client that already has this plan skip the body.
 * Free with the plans that include the natural voice.
 */
async function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const all = query.get("all") === "1" || query.get("all") === "true";
  const from = all ? 0 : wholeNumber(query.get("from"), 0);
  const count = all ? 0 : wholeNumber(query.get("count"), defaultCount);
  if (from === null || count === null || (!all && (count < 1 || count > maximumCount))) {
    return apiError(400, "invalid_request", `from must be a whole number and count between 1 and ${maximumCount}`);
  }

  try {
    if (!onDeviceVoiceInstalled()) throw new AiAccessError("unavailable", "The natural voice is not installed on this server.", "narration");
    await assertEntitled(userId, "narration", 0);
  } catch (error) {
    const response = aiErrorResponse(error);
    if (response) return response;
    throw error;
  }

  const entry = await db.entry.findFirst({ where: { id, userId }, select: { id: true, content: true, language: true } });
  if (!entry) return notFound("Entry");
  const language = speechLanguageOf(entry.language);
  if (!language) {
    return apiError(422, "unsupported_language", "The natural voice speaks English and Chinese; use the device's own voice for this article.");
  }

  const planner = await speechPlanner(language);
  // `voice` may list one voice per language (`af_heart,zf_001`); the first this model has wins.
  const requested = (query.get("voice") ?? "").split(",").map((id) => id.trim());
  const voice = planner.voice(requested.find((id) => planner.voices.includes(id)));
  const text = articleText(entry.content ?? "");
  const etag = speechPlanTag(text.contentHash, voice.id, all ? "all" : `${from}+${count}`, planner.model);
  // Not kept by browsers or proxies; the apps keep plans themselves and ask again with If-None-Match.
  const headers = { etag, "cache-control": "private, no-store" };
  if (matchesTag(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });

  const { paragraphs } = await planEntryParagraphs(entry.id, text, planner, voice, all ? "all" : { from, count });
  const download = planner.download(voice);
  const body = JSON.stringify({
    entryId: entry.id,
    language,
    model: planner.model,
    voice,
    voices: planner.voices,
    ...(download ? { download } : {}),
    sampleRate: planner.sampleRate,
    paragraphCount: text.paragraphs.length,
    from,
    paragraphs,
  });
  if (Buffer.byteLength(body) > maximumPlanBytes()) {
    return apiError(413, "plan_too_large", "This article's plan is too large to send at once; ask for it a page at a time with from and count.");
  }
  return new Response(body, { headers: { ...headers, "content-type": "application/json" } });
}

export const GET = apiRoute(handleGET);
