import { after } from "next/server";
import { z } from "zod";

import { invalidRequest, readJson } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { artifactKinds, processArtifact, requestArtifact } from "@/lib/ai/artifacts";
import { aiErrorResponse } from "@/lib/ai/http";
import { serializeArtifact } from "@/lib/ai/serialize";
import { db } from "@/lib/db";

const body = z.object({
  kind: z.enum(artifactKinds),
  entryId: z.string().min(1).max(100).optional(),
  notebookId: z.string().min(1).max(100).optional(),
  regenerate: z.boolean().optional(),
  /** For translations: the target language (a BCP 47 tag); the reader's preference when omitted. */
  language: z.string().min(2).max(35).optional(),
}).strict();

/** Queues a summary, Studio document, audio overview script, illustration, or translation, and starts it now. */
export async function POST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = body.safeParse(json.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  try {
    const artifact = await requestArtifact(userId, parsed.data.kind, parsed.data, { regenerate: parsed.data.regenerate, language: parsed.data.language });
    if (artifact.status === "queued") after(() => processArtifact(artifact.id));
    return Response.json(serializeArtifact(artifact), { status: artifact.status === "ready" ? 200 : 202 });
  } catch (error) {
    const response = aiErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

/** What was generated for an entry or a notebook, newest first. */
export async function GET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const url = new URL(request.url);
  const entryId = url.searchParams.get("entryId");
  const notebookId = url.searchParams.get("notebookId");
  if (Boolean(entryId) === Boolean(notebookId)) return Response.json({ error: { code: "invalid_request", message: "Give an entryId or a notebookId" } }, { status: 400 });
  const artifacts = await db.aiArtifact.findMany({ where: { userId, entryId, notebookId }, orderBy: { createdAt: "desc" }, take: 100 });
  return Response.json({ items: artifacts.map(serializeArtifact) });
}
