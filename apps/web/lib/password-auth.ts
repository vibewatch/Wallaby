import type { Prisma, User } from "@prisma/client";
import { compare } from "bcryptjs";

import { accountAddressThrottleKey, accountSettingsThrottleKey, checkThrottle, clearThrottle, recordThrottleFailure, throttleRules } from "@/lib/auth-throttle";
import { db } from "@/lib/db";
import { authFailures } from "@/lib/metrics";

type HeaderSource = { get(name: string): string | null } | undefined;
type PasswordVerification =
  | { status: "authenticated"; user: User }
  | { status: "invalid" | "limited" };

const dummyPasswordHash = "$2b$12$.nbEhCr3rkKmnHJ2u55HDuXi.bxzrKCzVU5qj5mm5dIlw/nobpD6.";

/**
 * Checks a sign-in password. Failures count against the account the identifier names (so its
 * username and email share one budget), per client address and with a higher ceiling from
 * everywhere, or, when none matches, against the typed identifier; and against the address.
 */
export async function verifyPasswordCredentials(identifier: string, password: string, headers?: HeaderSource): Promise<PasswordVerification> {
  const normalized = identifier.normalize("NFKC").trim();
  const bounded = normalized.length > 0 && normalized.length <= 320 && password.length > 0 && password.length <= 200;
  const user = bounded
    ? await db.user.findFirst({ where: { OR: [{ username: normalized }, { email: normalized.toLowerCase() }] } })
    : null;
  const rules = throttleRules.signIn(user ? { userId: user.id } : { identifier: normalized }, headers);
  if ((await checkThrottle(rules)).limited) return { status: "limited" };
  const valid = await compare(password.slice(0, 200), user?.passwordHash ?? dummyPasswordHash);
  if (!bounded || !user?.passwordHash || !valid) {
    authFailures.inc({ kind: "password" });
    const failure = await recordThrottleFailure(rules);
    return { status: failure.limited ? "limited" : "invalid" };
  }
  // Only this address's counter: the owner signing in gives no fresh guesses elsewhere.
  await clearThrottle(accountAddressThrottleKey(user.id, headers));
  return { status: "authenticated", user };
}

/**
 * Checks the password of a signed-in account before a sensitive change. Wrong guesses have a
 * small budget of their own and share the account's ceiling, so a stolen session cannot be
 * used to guess the password.
 */
export async function verifyCurrentPassword(userId: string, password: string): Promise<"valid" | "invalid" | "limited"> {
  const rules = throttleRules.currentPassword(userId);
  if ((await checkThrottle(rules)).limited) return "limited";
  const account = await db.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (account?.passwordHash && password.length <= 200 && await compare(password, account.passwordHash)) {
    await clearThrottle(accountSettingsThrottleKey(userId));
    return "valid";
  }
  authFailures.inc({ kind: "current_password" });
  return (await recordThrottleFailure(rules)).limited ? "limited" : "invalid";
}

/**
 * Everything that keeps an account signed in, ended together whenever its
 * password is changed or reset (browser sessions end with the `sessionVersion`
 * the caller raises). A recovery (an emailed or administrator reset) assumes the
 * account may be compromised and also revokes personal API tokens and the
 * signed image links already handed out; a change made with the current
 * password keeps them, so connected apps such as the browser extension stay
 * connected.
 */
export function signInRevocations(client: Prisma.TransactionClient, userId: string, { recovery }: { recovery: boolean }) {
  const where = { userId };
  return [
    client.trustedDevice.deleteMany({ where }),
    client.twoFactorChallenge.deleteMany({ where }),
    client.signInGrant.deleteMany({ where }),
    client.passwordResetToken.deleteMany({ where }),
    ...(recovery ? [client.apiToken.deleteMany({ where }), client.user.update({ where: { id: userId }, data: { mediaLinkVersion: { increment: 1 } } })] : []),
  ];
}
