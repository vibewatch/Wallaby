import { isIP } from "node:net";

import { db } from "@/lib/db";
import { databaseProvider } from "@/lib/database-provider";
import { sha256Hex } from "@/lib/hash";

type HeaderSource = { get(name: string): string | null } | undefined;

/**
 * One counter: after `maximum` failures within `windowMs`, the key is blocked for `blockMs`.
 * Keys never contain what was typed: identifiers and addresses are hashed, accounts are ids.
 */
export type ThrottleRule = { key: string; maximum: number; windowMs?: number; blockMs?: number };

const defaultWindowMs = 15 * 60 * 1_000;
const defaultBlockMs = 15 * 60 * 1_000;
const retentionMs = 24 * 60 * 60 * 1_000;

/** `over`: this use went past a rule's maximum (or came while blocked), so whatever it counts must not proceed. */
export type AuthThrottleDecision = { limited: boolean; retryAfterSeconds: number; over?: boolean };

export async function checkThrottle(rules: ThrottleRule[], now = new Date()): Promise<AuthThrottleDecision> {
  if (!rules.length) return { limited: false, retryAfterSeconds: 0 };
  const records = await db.authThrottle.findMany({ where: { key: { in: rules.map(({ key }) => key) } } });
  const blockedUntil = records.reduce<Date | null>((latest, record) => {
    if (!record.blockedUntil || record.blockedUntil <= now) return latest;
    return !latest || record.blockedUntil > latest ? record.blockedUntil : latest;
  }, null);
  return decision(blockedUntil, now);
}

/** Counts one failure (or, for rate limits, one use) against every rule. */
export async function recordThrottleFailure(rules: ThrottleRule[], now = new Date()): Promise<AuthThrottleDecision> {
  if (!rules.length) return { limited: false, retryAfterSeconds: 0 };
  let over = false;
  const latestBlock = await db.$transaction(async (transaction) => {
    let transactionBlock: Date | null = null;
    if (databaseProvider() === "postgresql") {
      // SQLite serializes writers; PostgreSQL needs keyed transaction locks to
      // keep concurrent read/modify/write counters from losing failures.
      for (const { key } of [...rules].sort((first, second) => first.key.localeCompare(second.key))) {
        await transaction.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      }
    }
    await transaction.authThrottle.deleteMany({ where: { updatedAt: { lt: new Date(now.getTime() - retentionMs) } } });
    for (const rule of rules) {
      const windowMs = rule.windowMs ?? defaultWindowMs;
      const current = await transaction.authThrottle.findUnique({ where: { key: rule.key } });
      const expired = !current || current.windowStartedAt <= new Date(now.getTime() - windowMs) || Boolean(current.blockedUntil && current.blockedUntil <= now);
      const failures = expired ? 1 : current.failures + 1;
      if (failures > rule.maximum || Boolean(current?.blockedUntil && current.blockedUntil > now)) over = true;
      const blockedUntil = failures >= rule.maximum ? new Date(now.getTime() + (rule.blockMs ?? defaultBlockMs)) : null;
      await transaction.authThrottle.upsert({
        where: { key: rule.key },
        create: { key: rule.key, failures, windowStartedAt: now, blockedUntil },
        update: { failures, windowStartedAt: expired ? now : current.windowStartedAt, blockedUntil },
      });
      if (blockedUntil && (!transactionBlock || blockedUntil > transactionBlock)) transactionBlock = blockedUntil;
    }
    return transactionBlock;
  });
  return { ...decision(latestBlock, now), over };
}

/** Takes back one use counted by `recordThrottleFailure` (charged before the outcome was known, and it succeeded). */
export async function releaseThrottleFailure(rules: ThrottleRule[]): Promise<void> {
  for (const rule of rules) {
    await db.authThrottle.updateMany({ where: { key: rule.key, failures: { gt: 0 } }, data: { failures: { decrement: 1 } } });
    await db.authThrottle.updateMany({ where: { key: rule.key, failures: { lt: rule.maximum } }, data: { blockedUntil: null } });
  }
}

export async function clearThrottle(...keys: string[]): Promise<void> {
  if (keys.length) await db.authThrottle.deleteMany({ where: { key: { in: keys } } });
}

function decision(blockedUntil: Date | null, now: Date): AuthThrottleDecision {
  return blockedUntil
    ? { limited: true, retryAfterSeconds: Math.max(1, Math.ceil((blockedUntil.getTime() - now.getTime()) / 1_000)) }
    : { limited: false, retryAfterSeconds: 0 };
}

/** A typed identifier that matches no account: hashed, so the table never holds what was typed. */
export function identityThrottleKey(identifier: string): string {
  return `identity:${sha256Hex(identifier.normalize("NFKC").trim().toLowerCase().slice(0, 320))}`;
}

/**
 * An account's password failures, wherever the password was typed: the sign-in form (by
 * username or by email, which count together), the token endpoint, and the current-password
 * checks in Settings. Cleared by a correct password.
 */
export function accountThrottleKey(userId: string): string {
  return `account:${userId}`;
}

/** An account's wrong two-step codes. A correct password does not clear it, so new challenges give no new guesses. */
export function twoFactorThrottleKey(userId: string): string {
  return `two-factor:${userId}`;
}

function addressRule(headers: HeaderSource, prefix: string, maximum: number): ThrottleRule[] {
  const address = clientAddress(headers);
  return address ? [{ key: `${prefix}:${sha256Hex(address)}`, maximum }] : [];
}

/** The rules each kind of attempt counts against. */
export const throttleRules = {
  /** Password sign-in: per account (or per typed identifier when none matches) and per address. */
  signIn(subject: { userId: string } | { identifier: string }, headers?: HeaderSource): ThrottleRule[] {
    const key = "userId" in subject ? accountThrottleKey(subject.userId) : identityThrottleKey(subject.identifier);
    return [{ key, maximum: 8 }, ...addressRule(headers, "address", 40)];
  },
  /** A current password typed in Settings: the account's password budget, shared with sign-in. */
  currentPassword(userId: string): ThrottleRule[] {
    return [{ key: accountThrottleKey(userId), maximum: 8 }];
  },
  /** Wrong two-step codes: ten an hour per account, whatever challenge they were sent to. */
  twoFactor(userId: string): ThrottleRule[] {
    return [{ key: twoFactorThrottleKey(userId), maximum: 10, windowMs: 60 * 60 * 1_000, blockMs: 60 * 60 * 1_000 }];
  },
  /** Two-step challenges started (each emailed code is one): ten per 15 minutes per account. */
  twoFactorChallenge(userId: string): ThrottleRule[] {
    return [{ key: `two-factor-challenge:${userId}`, maximum: 10 }];
  },
  /** Setup codes emailed to confirm email two-step verification: five per 15 minutes per account. */
  twoFactorSetupEmail(userId: string): ThrottleRule[] {
    return [{ key: `two-factor-setup-email:${userId}`, maximum: 5 }];
  },
  /** Reset requests: per typed identifier, and per address on a counter of their own. */
  passwordReset(identifier: string, headers?: HeaderSource): ThrottleRule[] {
    return [{ key: identityThrottleKey(`password-reset:${identifier}`), maximum: 8 }, ...addressRule(headers, "password-reset-address", 40)];
  },
  /**
   * First-run setup: per address, plus an instance-wide ceiling high enough that nobody can
   * lock the operator out by guessing (the 20-character code is not guessable anyway).
   */
  setup(headers?: HeaderSource): ThrottleRule[] {
    return [...addressRule(headers, "setup-address", 10), { key: "first-run-setup", maximum: 200 }];
  },
};

/** Proxies in front of Wallaby that append to `X-Forwarded-For`; one HTTPS reverse proxy unless configured. */
export const DEFAULT_TRUSTED_PROXY_HOPS = 1;

export function trustedProxyHops(env: Record<string, string | undefined> = process.env): number {
  const configured = env.WALLABY_TRUSTED_PROXY_HOPS?.trim();
  if (!configured) return DEFAULT_TRUSTED_PROXY_HOPS;
  const hops = /^\d{1,2}$/.test(configured) ? Number(configured) : NaN;
  return Number.isInteger(hops) && hops <= 10 ? hops : DEFAULT_TRUSTED_PROXY_HOPS;
}

/**
 * The client's address, as recorded by the trusted proxies. Each proxy appends the address it
 * received the request from to `X-Forwarded-For`, so with N trusted proxies the client is the Nth
 * entry from the right; everything left of it was sent by the client and can be anything. With no
 * trusted proxy (0) the header is ignored. `X-Real-IP` is not used: a proxy that does not set it
 * passes a client's own value through.
 */
export function clientAddress(headers?: HeaderSource, hops = trustedProxyHops()): string | null {
  if (hops < 1) return null;
  const entries = (headers?.get("x-forwarded-for") ?? "").split(",").map((entry) => entry.trim());
  if (entries.length < hops) return null;
  const candidate = entries[entries.length - hops];
  return candidate && isIP(candidate) ? candidate : null;
}
