import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { allAnnotationsZip, attachment, publicOrigin } from "@/lib/annotation-export";
import { apiRoute } from "@/lib/api";

/** Every article's highlights as Markdown files in one ZIP, ready to drop into an Obsidian vault. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const archive = await allAnnotationsZip(userId, publicOrigin(request));
  return new Response(new Uint8Array(archive).buffer, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": attachment(`wallaby-highlights-${new Date().toISOString().slice(0, 10)}.zip`),
      "cache-control": "private, no-store",
    },
  });
}

export const GET = apiRoute(handleGET);
