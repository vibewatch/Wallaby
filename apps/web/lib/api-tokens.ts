import { createHash, randomBytes } from "node:crypto";

import { db } from "@/lib/db";
import { verifyPasswordCredentials } from "@/lib/password-auth";
import { consumeSignInGrant, createLoginChallenge, getLoginChallenge, TwoFactorRateLimitedError, verifyLoginChallenge, type EmailCodeSender } from "@/lib/two-factor";

type HeaderSource = { get(name: string): string | null } | undefined;

export const apiTokenScopes = ["read", "write"] as const;
export type ApiTokenScope = (typeof apiTokenScopes)[number];
/** The lifetimes offered when a token is created in Settings; null never expires. */
export const apiTokenLifetimes = [null, 30, 90, 365] as const;

/**
 * Creates a personal API token named [name] and returns it; only its hash is kept. A `read`
 * token may only make GET and HEAD requests. Without [expiresInDays] it lasts until revoked.
 */
export async function issueApiToken(userId: string, name: string, options: { scope?: ApiTokenScope; expiresInDays?: number | null } = {}): Promise<string> {
  const token = `wby_${randomBytes(32).toString("base64url")}`;
  const expiresAt = options.expiresInDays ? new Date(Date.now() + options.expiresInDays * 24 * 60 * 60 * 1_000) : null;
  await db.apiToken.create({ data: { userId, name, scope: options.scope ?? "write", expiresAt, tokenHash: createHash("sha256").update(token).digest("hex") } });
  return token;
}

/** App sign-ins (POST /api/tokens) last a year; signing in again issues a fresh token. */
export const appTokenDays = 365;

export type TokenSignIn =
  | { status: "issued"; token: string }
  | { status: "two_factor"; challenge: string; method: "TOTP" | "EMAIL"; destination?: string }
  | { status: "invalid" }
  | { status: "limited"; message?: string }
  | { status: "code_invalid" | "unavailable"; message: string };

/**
 * Signs in an app with a username (or email) and password, as the web's sign-in does, with the
 * same throttling. Without two-step verification it returns a new token named [deviceName]; with
 * it, a challenge to answer with [confirmTokenSignIn].
 */
export async function signInForToken(
  input: { username: string; password: string; deviceName: string },
  headers?: HeaderSource,
  sender?: EmailCodeSender,
): Promise<TokenSignIn> {
  const verification = await verifyPasswordCredentials(input.username, input.password, headers);
  if (verification.status !== "authenticated") return { status: verification.status };
  const user = verification.user;
  if (user.twoFactorMethod === "TOTP" || user.twoFactorMethod === "EMAIL") {
    let challenge: string;
    try {
      challenge = await createLoginChallenge(user.id, user.twoFactorMethod, sender);
    } catch (error) {
      if (error instanceof TwoFactorRateLimitedError) return { status: "limited", message: error.message };
      return { status: "unavailable", message: user.twoFactorMethod === "EMAIL" ? "The sign-in code could not be delivered. Contact the instance administrator." : "Two-step sign-in could not be started." };
    }
    const pending = await getLoginChallenge(challenge);
    return { status: "two_factor", challenge, method: user.twoFactorMethod, destination: pending?.destination };
  }
  return { status: "issued", token: await issueApiToken(user.id, input.deviceName, { expiresInDays: appTokenDays }) };
}

/** Finishes a two-step sign-in with the authenticator, emailed, or recovery [code]. */
export async function confirmTokenSignIn(input: { challenge: string; code: string; deviceName: string }): Promise<TokenSignIn> {
  const verified = await verifyLoginChallenge(input.challenge, input.code);
  if (!verified.ok) return verified.limited ? { status: "limited", message: verified.error } : { status: "code_invalid", message: verified.error };
  const user = await consumeSignInGrant(verified.grant);
  if (!user) return { status: "code_invalid", message: "This sign-in expired. Start again." };
  return { status: "issued", token: await issueApiToken(user.id, input.deviceName, { expiresInDays: appTokenDays }) };
}
