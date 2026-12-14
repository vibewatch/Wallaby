import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { notFound } from "@/lib/api";
import { attachment, entryAnnotationMarkdown, publicOrigin } from "@/lib/annotation-export";

type RouteContext = { params: Promise<{ id: string }> };

/** An article's highlights as Markdown with YAML front matter, rendered with the user's template. */
export async function GET(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const file = await entryAnnotationMarkdown(userId, id, publicOrigin(request));
  if (!file) return notFound("Entry");
  return new Response(file.markdown, {
    headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": attachment(file.fileName), "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
}
