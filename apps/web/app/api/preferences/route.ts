import { apiRoute, invalidRequest, readJson } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { loadPreferences, preferencesPatch, updatePreferences } from "@/lib/user-preferences";

async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  return Response.json(await loadPreferences(userId));
}

/** Changes any subset of the preferences and returns all of them. */
async function handlePATCH(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = preferencesPatch.safeParse(json.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  return Response.json(await updatePreferences(userId, parsed.data));
}

export const GET = apiRoute(handleGET);
export const PATCH = apiRoute(handlePATCH);
