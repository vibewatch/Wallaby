import { isIP } from "node:net";

import { db } from "@/lib/db";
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

export type AuthThrottleDecision = { limited: boolean; retryAfterSeconds: number };

export async function checkThrottle(rules: ThrottleRule[], now = new Date()): Promise<AuthThrottleDecision> {
  if (!rules.length) return { limited: false, retryAfterSeconds: 0 };
  const records = await db.authThrottle.findMany({ where: { key: { in: rules.map(({ key }) => key) } } });
  const blockedUntil = records.reduce<Date | null>((latest, record) => {
    if (!record.blockedUntil || record.blockedUntil <= now) return latest;
    return !latest || record.blockedUntil > latest ? record.blockedUntil : latest;
  }, null);
  return decision(blockedUntil, now);
}

/**
 * Counts one failure (or, for rate limits, one use) against every rule. Each counter changes in
 * single statements (reset an ended window, then increment), never in an interactive transaction:
 * on SQLite one would hold the write lock while waiting on this process, and requests arriving
 * together could stall each other until the database timeout.
 */
export async function recordThrottleFailure(rules: ThrottleRule[], now = new Date()): Promise<AuthThrottleDecision> {
  if (!rules.length) return { limited: false, retryAfterSeconds: 0 };
  await db.authThrottle.deleteMany({ where: { updatedAt: { lt: new Date(now.getTime() - retentionMs) } } });
  let latestBlock: Date | null = null;
  for (const rule of rules) {
    const windowStart = new Date(now.getTime() - (rule.windowMs ?? defaultWindowMs));
    const [, counter] = await db.$transaction([
      db.authThrottle.updateMany({
        where: { key: rule.key, OR: [{ windowStartedAt: { lte: windowStart } }, { blockedUntil: { lte: now } }] },
        data: { failures: 0, windowStartedAt: now, blockedUntil: null },
      }),
      db.authThrottle.upsert({
        where: { key: rule.key },
        create: { key: rule.key, failures: 1, windowStartedAt: now },
        update: { failures: { increment: 1 } },
      }),
    ]);
    if (counter.failures < rule.maximum) continue;
    const blockedUntil = new Date(now.getTime() + (rule.blockMs ?? defaultBlockMs));
    await db.authThrottle.update({ where: { key: rule.key }, data: { blockedUntil } });
    if (!latestBlock || blockedUntil > latestBlock) latestBlock = blockedUntil;
  }
  return decision(latestBlock, now);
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
 * An account's password failures from everywhere together: the sign-in form (by username or
 * by email, which count together), the token endpoint, and the current-password checks in
 * Settings. Its ceiling is high, so strangers cannot lock the owner out; the low limits are per
 * client address (see [throttleRules]).
 */
export function accountThrottleKey(userId: string): string {
  return `account:${userId}`;
}

/** One client address's password failures against an account (`unknown` when the address is not known). */
export function accountAddressThrottleKey(userId: string, headers?: HeaderSource): string {
  const address = clientAddress(headers);
  return `account:${userId}:${address ? sha256Hex(address) : "unknown"}`;
}

/** Wrong current passwords typed in Settings by a signed-in browser. */
export function accountSettingsThrottleKey(userId: string): string {
  return `account:${userId}:settings`;
}

/** Ends every password counter of an account, after its owner proved control another way (a reset link). */
export async function clearAccountThrottle(userId: string): Promise<void> {
  await db.authThrottle.deleteMany({ where: { OR: [{ key: accountThrottleKey(userId) }, { key: { startsWith: `account:${userId}:` } }] } });
}

const accountPasswordCeiling: ThrottleRule["maximum"] = 100;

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
  /**
   * Password sign-in: eight failures per account and client address, a hundred per account from
   * everywhere, and forty per address whatever account was tried. An identifier that matches no
   * account counts on its own key instead.
   */
  signIn(subject: { userId: string } | { identifier: string }, headers?: HeaderSource): ThrottleRule[] {
    const account = "userId" in subject
      ? [{ key: accountAddressThrottleKey(subject.userId, headers), maximum: 8 }, { key: accountThrottleKey(subject.userId), maximum: accountPasswordCeiling }]
      : [{ key: identityThrottleKey(subject.identifier), maximum: 8 }];
    return [...account, ...addressRule(headers, "address", 40)];
  },
  /** A current password typed in Settings: eight on its own counter, and the account's ceiling shared with sign-in. */
  currentPassword(userId: string): ThrottleRule[] {
    return [{ key: accountSettingsThrottleKey(userId), maximum: 8 }, { key: accountThrottleKey(userId), maximum: accountPasswordCeiling }];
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
