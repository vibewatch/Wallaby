import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, notFound } from "@/lib/api";
import { onDeviceVoiceDirectory, onDeviceVoiceInstalled } from "@/lib/ai/availability";
import { aiErrorResponse } from "@/lib/ai/http";
import { articleParagraphs } from "@/lib/ai/sources";
import { AiAccessError, assertEntitled } from "@/lib/billing/entitlements";
import { db } from "@/lib/db";
import { loadParadeeConfig, planParagraph, planVoice, planVoices } from "@/lib/ondevice-tts/speech-plan";

const defaultCount = 4;
const maximumCount = 20;

function wholeNumber(value: string | null, fallback: number): number | null {
  if (value === null || value === "") return fallback;
  return /^\d{1,6}$/.test(value) ? Number(value) : null;
}

/**
 * Speech plans for an entry's paragraphs, for apps that run the natural voice on the device
 * themselves (the Android app): model inputs and word-to-token alignment, but no audio.
 * `?voice=af_heart&from=0&count=4`. Free with the plans that include the natural voice.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const from = wholeNumber(query.get("from"), 0);
  const count = wholeNumber(query.get("count"), defaultCount);
  if (from === null || count === null || count < 1 || count > maximumCount) {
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
  if (entry.language && !entry.language.toLowerCase().startsWith("en")) {
    return apiError(422, "unsupported_language", "The natural voice speaks English; use the device's own voice for this article.");
  }

  const config = await loadParadeeConfig(onDeviceVoiceDirectory);
  const voice = planVoice(config, query.get("voice"));
  const paragraphs = articleParagraphs(entry.content ?? "");
  const planned = [];
  for (let index = from; index < Math.min(paragraphs.length, from + count); index++) {
    planned.push(await planParagraph(index, paragraphs[index]!, config, voice));
  }

  return Response.json({
    entryId: entry.id,
    /** Plans are only valid for this model; a device with another one must not use them. */
    model: "paradee-8m-v1.3",
    voice,
    voices: planVoices,
    sampleRate: config.sample_rate ?? 24_000,
    paragraphCount: paragraphs.length,
    from,
    paragraphs: planned,
  }, { headers: { "cache-control": "private, no-store" } });
}
