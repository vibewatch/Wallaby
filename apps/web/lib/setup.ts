import { createHash, randomInt, timingSafeEqual } from "node:crypto";

import { hash } from "bcryptjs";

import { checkAuthThrottle, clearIdentityThrottle, recordAuthFailure } from "@/lib/auth-throttle";
import { type AdministratorInput } from "@/lib/administrator";
import { db } from "@/lib/db";
import { formatLogLine } from "@/lib/log";

type HeaderSource = { get(name: string): string | null } | undefined;

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_LENGTH = 20;
export const SETUP_CODE_LIFETIME_MS = 24 * 60 * 60 * 1_000;
/** Failed setup attempts share one throttle identity, whoever makes them. */
const THROTTLE_IDENTITY = "first-run-setup";

/**
 * A new instance has no accounts, and its setup page must not be claimable by
 * whoever reaches it first. While no administrator exists, each server start
 * prints a one-time code to its own log; only someone who can read that log
 * can create the first administrator. Only the code's hash is stored.
 */
export async function needsSetup(): Promise<boolean> {
  return (await db.user.count({ where: { role: "ADMIN" } })) === 0;
}

/** Issues a fresh code when setup is pending, replacing any earlier one, and clears it otherwise. */
export async function issueSetupCode(now = new Date()): Promise<string | null> {
  if (!await needsSetup()) {
    await db.instanceConfiguration.updateMany({ where: { id: "default" }, data: { setupCodeHash: null, setupCodeExpiresAt: null } });
    return null;
  }
  const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
  const data = { setupCodeHash: digest(code), setupCodeExpiresAt: new Date(now.getTime() + SETUP_CODE_LIFETIME_MS) };
  await db.instanceConfiguration.upsert({ where: { id: "default" }, create: { id: "default", ...data }, update: data });
  return formatSetupCode(code);
}

function formatSetupCode(code: string): string {
  return code.match(/.{1,4}/g)!.join("-");
}

/** The code as typed: spaces, dashes, and case do not matter. */
function normalizeSetupCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]+/g, "");
}

export type SetupResult = "created" | "invalid" | "taken" | "limited" | "complete";

/**
 * Creates the first administrator. Claiming the code and creating the account
 * happen in one transaction that clears the code, so of two concurrent
 * attempts with the right code only one can succeed.
 */
export async function completeSetup(code: string, input: AdministratorInput, headers?: HeaderSource, now = new Date()): Promise<SetupResult> {
  if ((await checkAuthThrottle(THROTTLE_IDENTITY, headers, now)).limited) return "limited";
  if (!await needsSetup()) return "complete";
  // A wrong code is turned away before the password is hashed, so guessing costs the server no bcrypt work.
  // The transaction below claims the code again, so this check cannot let two attempts both succeed.
  const offered = Buffer.from(digest(normalizeSetupCode(code)));
  const issued = await db.instanceConfiguration.findUnique({ where: { id: "default" }, select: { setupCodeHash: true, setupCodeExpiresAt: true } });
  const expected = Buffer.from(issued?.setupCodeHash ?? "");
  if (!issued?.setupCodeExpiresAt || issued.setupCodeExpiresAt <= now || expected.length !== offered.length || !timingSafeEqual(expected, offered)) {
    await recordAuthFailure(THROTTLE_IDENTITY, headers, now);
    return "invalid";
  }
  const passwordHash = await hash(input.password, 12);
  const outcome = await db.$transaction(async (transaction): Promise<"created" | "invalid" | "taken"> => {
    const claimed = await transaction.instanceConfiguration.updateMany({
      where: { id: "default", setupCodeHash: digest(normalizeSetupCode(code)), setupCodeExpiresAt: { gt: now } },
      data: { setupCodeHash: null, setupCodeExpiresAt: null },
    });
    if (claimed.count !== 1) return "invalid";
    if (await transaction.user.count({ where: { role: "ADMIN" } })) return "invalid";
    const email = input.email?.toLowerCase() || null;
    if (await transaction.user.findFirst({ where: { OR: [{ username: input.username }, ...(email ? [{ email }] : [])] }, select: { id: true } })) {
      // Throwing rolls back the claim, so the code stays usable with another username.
      throw new UsernameTakenError();
    }
    await transaction.user.create({
      data: { username: input.username, email, name: "Administrator", passwordHash, role: "ADMIN", preference: { create: {} } },
    });
    return "created";
  }).catch((error: unknown) => {
    if (error instanceof UsernameTakenError) return "taken" as const;
    throw error;
  });
  if (outcome === "taken") return "taken";
  if (outcome === "invalid") {
    await recordAuthFailure(THROTTLE_IDENTITY, headers, now);
    return "invalid";
  }
  await clearIdentityThrottle(THROTTLE_IDENTITY);
  return "created";
}

/** Called on server start: prints the code where only the operator can read it. */
export async function announceSetupCode(log: (line: string) => void = console.info): Promise<void> {
  try {
    const code = await issueSetupCode();
    if (!code) return;
    // Printed whatever LOG_LEVEL is: without it, nobody can finish setting up the instance.
    log(formatLogLine("info", "setup.code_issued", {
      message: `No administrator exists yet. Open /setup and enter this one-time code to create one: ${code}. It expires in 24 hours; restarting prints a new code.`,
      code,
    }, undefined, { always: true })!);
  } catch {
    // A database that is not migrated yet must not stop the server; setup simply waits for a restart.
    log(formatLogLine("warn", "setup.code_unavailable", { message: "Could not check whether first-run setup is needed; restart once the database is ready." }, undefined, { always: true })!);
  }
}

class UsernameTakenError extends Error {}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
