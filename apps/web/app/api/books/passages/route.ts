import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, invalidRequest, jsonBodyLimits, readJson } from "@/lib/api";
import { addBookPassage, passageInput } from "@/lib/books";
import { serializeAnnotation } from "@/lib/entry-serializer";

/** Adds a passage from a paper book (scanned or typed) to that book's entry, as a highlight. */
async function handlePOST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const body = await readJson(request, jsonBodyLimits.annotation);
  if (!body.ok) return body.response;
  const parsed = passageInput.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const added = await addBookPassage(userId, parsed.data);
  return Response.json({ book: added.book, annotation: serializeAnnotation(added.annotation) }, { status: added.created ? 201 : 200 });
}

export const POST = apiRoute(handlePOST);
