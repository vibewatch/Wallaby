import { z } from "zod";

import { apiError, apiRoute, bodyTooLarge, jsonBodyLimits, readJsonBody } from "@/lib/api";
import { confirmTokenSignIn, signInForToken, type TokenSignIn } from "@/lib/api-tokens";

const deviceName = z.string().trim().min(1).max(100);
const passwordStep = z.object({ username: z.string().min(1).max(320), password: z.string().min(1).max(200), deviceName });
const codeStep = z.object({ challenge: z.string().min(1).max(200), code: z.string().trim().min(1).max(64), deviceName });

/**
 * Signs a phone app in and returns a personal API token named after the device, listed and
 * revocable under Settings → API access. Send `{ username, password, deviceName }`; an account
 * with two-step verification answers `202` with a `challenge`, to send back with the `code`.
 */
async function handlePOST(request: Request) {
  // Read before anyone is signed in, so bounded like every other JSON body.
  const read = await readJsonBody(request, jsonBodyLimits.default);
  if (!read.ok && read.tooLarge) return bodyTooLarge(jsonBodyLimits.default);
  const body = read.ok ? read.value : null;
  const code = codeStep.safeParse(body);
  if (code.success) return respond(await confirmTokenSignIn(code.data));
  const password = passwordStep.safeParse(body);
  if (!password.success) return apiError(400, "invalid_request", "Send username, password, and deviceName, or challenge, code, and deviceName.");
  return respond(await signInForToken(password.data, request.headers));
}

function respond(result: TokenSignIn): Response {
  switch (result.status) {
    case "issued":
      return Response.json({ token: result.token }, { status: 201, headers: { "Cache-Control": "no-store" } });
    case "two_factor":
      return Response.json({ challenge: result.challenge, method: result.method, destination: result.destination ?? null }, { status: 202, headers: { "Cache-Control": "no-store" } });
    case "limited":
      return apiError(429, "rate_limited", result.message ?? "Too many sign-in attempts. Wait 15 minutes and try again.");
    case "invalid":
      return apiError(401, "invalid_credentials", "The username or password is incorrect.");
    case "code_invalid":
      return apiError(401, "invalid_code", result.message);
    case "unavailable":
      return apiError(503, "two_factor_unavailable", result.message);
  }
}

export const POST = apiRoute(handlePOST);
