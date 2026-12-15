import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, notFound } from "@/lib/api";
import { db } from "@/lib/db";
import { readOriginalFile } from "@/lib/pdf-upload";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

/** The file an entry was made from, as it was uploaded. */
async function handleGET(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const entry = await db.entry.findFirst({ where: { id, userId }, select: { originalPath: true, originalName: true } });
  if (!entry?.originalPath) return notFound("Original file");
  let bytes: Buffer;
  try { bytes = await readOriginalFile(entry.originalPath); }
  catch { return notFound("Original file"); }
  const name = entry.originalName || "document.pdf";
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      // An ASCII fallback for old clients, and the exact name per RFC 6266.
      "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}

export const GET = apiRoute(handleGET);
