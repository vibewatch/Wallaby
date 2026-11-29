import type { Prisma, User } from "@prisma/client";
import { compare } from "bcryptjs";

import { checkAuthThrottle, clearIdentityThrottle, recordAuthFailure } from "@/lib/auth-throttle";
import { db } from "@/lib/db";

type HeaderSource = { get(name: string): string | null } | undefined;
type PasswordVerification =
  | { status: "authenticated"; user: User }
  | { status: "invalid" | "limited" };

const dummyPasswordHash = "$2b$12$.nbEhCr3rkKmnHJ2u55HDuXi.bxzrKCzVU5qj5mm5dIlw/nobpD6.";

export async function verifyPasswordCredentials(identifier: string, password: string, headers?: HeaderSource): Promise<PasswordVerification> {
  const normalized = identifier.normalize("NFKC").trim();
  if ((await checkAuthThrottle(normalized, headers)).limited) return { status: "limited" };
  const bounded = normalized.length > 0 && normalized.length <= 320 && password.length > 0 && password.length <= 200;
  const user = bounded
    ? await db.user.findFirst({ where: { OR: [{ username: normalized }, { email: normalized.toLowerCase() }] } })
    : null;
  const valid = await compare(password.slice(0, 200), user?.passwordHash ?? dummyPasswordHash);
  if (!bounded || !user?.passwordHash || !valid) {
    const failure = await recordAuthFailure(normalized, headers);
    return { status: failure.limited ? "limited" : "invalid" };
  }
  await clearIdentityThrottle(normalized);
  return { status: "authenticated", user };
}

/**
 * Everything that keeps an account signed in, ended together whenever its
 * password is changed or reset. A recovery (an emailed or administrator reset)
 * assumes the account may be compromised and also revokes personal API
 * tokens; a change made with the current password keeps them, so connected
 * apps such as the browser extension stay connected.
 */
export function signInRevocations(client: Prisma.TransactionClient, userId: string, { recovery }: { recovery: boolean }) {
  const where = { userId };
  return [
    client.session.deleteMany({ where }),
    client.trustedDevice.deleteMany({ where }),
    client.twoFactorChallenge.deleteMany({ where }),
    client.signInGrant.deleteMany({ where }),
    client.passwordResetToken.deleteMany({ where }),
    ...(recovery ? [client.apiToken.deleteMany({ where })] : []),
  ];
}
