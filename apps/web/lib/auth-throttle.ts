import { createHash } from "node:crypto";
import { isIP } from "node:net";

import { db } from "@/lib/db";
import { databaseProvider } from "@/lib/database-provider";

type HeaderSource = { get(name: string): string | null } | undefined;
type ThrottleKey = { key: string; maximum: number };

const windowMs = 15 * 60 * 1_000;
const blockMs = 15 * 60 * 1_000;
const retentionMs = 24 * 60 * 60 * 1_000;

export type AuthThrottleDecision = { limited: boolean; retryAfterSeconds: number };

export async function checkAuthThrottle(identifier: string, headers?: HeaderSource, now = new Date()): Promise<AuthThrottleDecision> {
  const rules = throttleKeys(identifier, headers);
  const records = await db.authThrottle.findMany({ where: { key: { in: rules.map(({ key }) => key) } } });
  const blockedUntil = records.reduce<Date | null>((latest, record) => {
    if (!record.blockedUntil || record.blockedUntil <= now) return latest;
    return !latest || record.blockedUntil > latest ? record.blockedUntil : latest;
  }, null);
  return blockedUntil
    ? { limited: true, retryAfterSeconds: Math.max(1, Math.ceil((blockedUntil.getTime() - now.getTime()) / 1_000)) }
    : { limited: false, retryAfterSeconds: 0 };
}

export async function recordAuthFailure(identifier: string, headers?: HeaderSource, now = new Date()): Promise<AuthThrottleDecision> {
  const rules = throttleKeys(identifier, headers);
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
      const current = await transaction.authThrottle.findUnique({ where: { key: rule.key } });
      const expired = !current || current.windowStartedAt <= new Date(now.getTime() - windowMs) || Boolean(current.blockedUntil && current.blockedUntil <= now);
      const failures = expired ? 1 : current.failures + 1;
      const blockedUntil = failures >= rule.maximum ? new Date(now.getTime() + blockMs) : null;
      await transaction.authThrottle.upsert({
        where: { key: rule.key },
        create: { key: rule.key, failures, windowStartedAt: now, blockedUntil },
        update: { failures, windowStartedAt: expired ? now : current.windowStartedAt, blockedUntil },
      });
      if (blockedUntil && (!transactionBlock || blockedUntil > transactionBlock)) transactionBlock = blockedUntil;
    }
    return transactionBlock;
  });
  return latestBlock
    ? { limited: true, retryAfterSeconds: Math.max(1, Math.ceil((latestBlock.getTime() - now.getTime()) / 1_000)) }
    : { limited: false, retryAfterSeconds: 0 };
}

export async function clearIdentityThrottle(identifier: string): Promise<void> {
  await db.authThrottle.deleteMany({ where: { key: identityThrottleKey(identifier) } });
}

export function identityThrottleKey(identifier: string): string {
  return `identity:${digest(identifier.normalize("NFKC").trim().toLowerCase().slice(0, 320))}`;
}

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

function throttleKeys(identifier: string, headers?: HeaderSource): ThrottleKey[] {
  const keys: ThrottleKey[] = [{ key: identityThrottleKey(identifier), maximum: 8 }];
  const address = clientAddress(headers);
  if (address) keys.push({ key: `address:${digest(address)}`, maximum: 40 });
  return keys;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
