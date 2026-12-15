import { createHash } from "node:crypto";

import { auth } from "@/auth";
import { db } from "@/lib/db";
import { apiError, ApiResponseError } from "@/lib/api";
import { authFailures } from "@/lib/metrics";
import { isCrossOriginBrowserWrite } from "@/lib/request-origin";

/** Methods a `read` token may use. */
const readMethods = new Set(["GET", "HEAD"]);

/**
 * The signed-in user's id, from the session or a bearer token, or null. A `read` token used
 * for any other method throws an `ApiResponseError` that `apiRoute` answers with 403.
 */
export async function authenticateApiRequest(request: Request): Promise<string | null> {
  const session = await auth();
  if (session?.user?.id && !isCrossOriginBrowserWrite(request)) return session.user.id;

  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  const rawToken = authorization.slice(7).trim();
  const hash = createHash("sha256").update(rawToken).digest("hex");
  const token = await db.apiToken.findUnique({ where: { tokenHash: hash } });
  const now = new Date();
  if (!token || (token.expiresAt && token.expiresAt < now)) {
    authFailures.inc({ kind: "api_token" });
    return null;
  }
  if (token.scope !== "write" && !readMethods.has(request.method.toUpperCase())) {
    authFailures.inc({ kind: "api_token_scope" });
    throw new ApiResponseError(apiError(403, "insufficient_scope", "This token can only read. Create a token with write access under Settings → API access."));
  }
  // Settings shows the day a token was last used; a client making many requests should not make each a database write.
  if (!token.lastUsedAt || now.getTime() - token.lastUsedAt.getTime() > 60_000) {
    await db.apiToken.update({ where: { id: token.id }, data: { lastUsedAt: now } });
  }
  return token.userId;
}

export function unauthorized() {
  return apiError(401, "access_denied", "Authentication required");
}
