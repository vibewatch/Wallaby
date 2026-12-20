import { Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { featureLabels, isPlanId, planFor, plans, type AiFeature, type Plan } from "@/lib/billing/plans";
import { recordUpgrade, recordUsageEvent } from "@/lib/usage";

/** Stripe statuses that keep a paid plan in force; `past_due` stays usable while Stripe retries the payment. */
export const activeStatuses = new Set(["active", "trialing", "past_due"]);

export type PlanState = {
  plan: Plan;
  /** The plan as stored, even when it is not in force, so settings can explain why. */
  storedPlan: Plan;
  status: string;
  source: "stripe" | "admin" | "none";
  periodStart: Date;
  periodEnd: Date;
  cancelAtPeriodEnd: boolean;
  creditsUsed: number;
  creditsLeft: number;
  stripeCustomerId: string | null;
};

/** The calendar month in UTC, the credit period of granted and free plans. */
function calendarPeriod(now = new Date()): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

export async function planState(userId: string, now = new Date(), client: Prisma.TransactionClient = db): Promise<PlanState> {
  const subscription = await client.subscription.findUnique({ where: { userId } });
  const storedPlan = plans[isPlanId(subscription?.plan) ? subscription.plan : "free"];
  const inForce = Boolean(subscription && activeStatuses.has(subscription.status)
    && (subscription.source !== "stripe" || !subscription.currentPeriodEnd || subscription.currentPeriodEnd > new Date(now.getTime() - 3 * 86_400_000)));
  const plan = inForce ? storedPlan : plans.free;
  const stripePeriod = subscription?.source === "stripe" && subscription.currentPeriodStart && subscription.currentPeriodEnd
    && subscription.currentPeriodStart <= now && now < subscription.currentPeriodEnd;
  const period = stripePeriod
    ? { start: subscription.currentPeriodStart!, end: subscription.currentPeriodEnd! }
    : calendarPeriod(now);
  const used = await client.aiUsage.aggregate({ where: { userId, createdAt: { gte: period.start, lt: period.end } }, _sum: { credits: true } });
  const creditsUsed = used._sum.credits ?? 0;
  return {
    plan,
    storedPlan,
    status: subscription?.status ?? "active",
    source: subscription ? (subscription.source === "stripe" ? "stripe" : "admin") : "none",
    periodStart: period.start,
    periodEnd: period.end,
    cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
    creditsUsed,
    creditsLeft: Math.max(0, plan.monthlyCredits - creditsUsed),
    stripeCustomerId: subscription?.stripeCustomerId ?? null,
  };
}

/**
 * Why an AI action cannot run: no plan includes it for this reader, the period's credits are
 * spent, it is not set up, or the reader already has as many AI calls in flight as allowed.
 */
export class AiAccessError extends Error {
  constructor(readonly reason: "plan" | "credits" | "unavailable" | "busy", message: string, readonly feature: AiFeature) {
    super(message);
    this.name = "AiAccessError";
  }
}

function planRefusal(feature: AiFeature): AiAccessError {
  return new AiAccessError("plan", `${featureLabels[feature]} come with Wallaby ${planFor(feature).name}.`, feature);
}

function creditsRefusal(feature: AiFeature, credits: number, left: number, state: PlanState): AiAccessError {
  return new AiAccessError("credits", `This needs ${credits} credits and ${left} are left this period. Credits renew on ${state.periodEnd.toISOString().slice(0, 10)}.`, feature);
}

/**
 * Throws unless the reader's plan includes the feature and has the credits for it. This alone does
 * not hold the credits: before a model call, use `reserveAiCall` or `claimAiCall`.
 */
export async function assertEntitled(userId: string, feature: AiFeature, credits: number): Promise<PlanState> {
  const state = await planState(userId);
  if (!state.plan.features.includes(feature)) {
    // A refused attempt still says which feature drew the reader to Studio.
    await recordUsageEvent(userId, "studio_feature_used", { feature, value: 0 });
    throw planRefusal(feature);
  }
  if (state.creditsLeft < credits) throw creditsRefusal(feature, credits, state.creditsLeft, state);
  return state;
}

/** AI calls one reader may have in flight at once (answers being written and Studio items queued or running). */
export function maximumAiCallsInFlight(): number {
  const value = Number.parseInt(process.env.WALLABY_AI_MAX_IN_FLIGHT ?? "", 10);
  return Number.isInteger(value) && value > 0 ? value : 2;
}

/** A reservation's lifetime: longer than any one answer can take, so only a stopped process's reservation expires. */
export const reservationLifetimeMs = 10 * 60_000;
/** A Studio item waiting or running that was last touched this long ago no longer holds a place or credits. */
export const pendingArtifactLifetimeMs = 30 * 60_000;

/**
 * Checks the reader's plan, credits, and calls in flight, and holds a place and the credits with
 * `claim`, atomically: a per-reader lock (an update of the reader's row, which PostgreSQL locks
 * until commit and SQLite serializes as a write) makes concurrent checks wait their turn, across
 * the web and worker processes. In flight are unexpired reservations and Studio items queued or
 * running; their credits count as spent.
 * `reuse`, when supplied, rechecks an existing result under the lock before testing limits.
 */
export async function claimAiCall<T>(userId: string, feature: AiFeature, credits: number, claim: (transaction: Prisma.TransactionClient) => Promise<T>, now = new Date(), reuse?: (transaction: Prisma.TransactionClient) => Promise<T | null>): Promise<T> {
  // Claims for one reader wait for each other; when the database can't take the claim in time (SQLite
  // locked by another writer, a transaction that couldn't start or conflicted), it is tried again, and
  // after that the reader is told to try again rather than shown a server error.
  for (let attempt = 1; ; attempt++) {
    try {
      return await claimOnce(userId, feature, credits, claim, now, reuse);
    } catch (error) {
      if (!contended(error)) throw error;
      if (attempt >= claimAttempts) throw new AiAccessError("busy", "Too many AI requests are starting at once. Try again in a moment.", feature);
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt + Math.random() * 100));
    }
  }
}

const claimAttempts = 5;

/** A database error that means "not now": the claim can simply be tried again. */
function contended(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) && !(error instanceof Prisma.PrismaClientUnknownRequestError)) return false;
  const code = (error as { code?: string }).code;
  return code === "P2028" || code === "P2034" || code === "P1008" || /database is locked|SQLITE_BUSY|Transaction already closed|could not serialize|deadlock/i.test(error.message);
}

async function claimOnce<T>(userId: string, feature: AiFeature, credits: number, claim: (transaction: Prisma.TransactionClient) => Promise<T>, now: Date, reuse?: (transaction: Prisma.TransactionClient) => Promise<T | null>): Promise<T> {
  let refusedByPlan = false;
  try {
    return await db.$transaction(async (transaction) => {
      await transaction.$executeRaw`UPDATE "User" SET "sessionVersion" = "sessionVersion" WHERE "id" = ${userId}`;
      const existing = await reuse?.(transaction);
      if (existing != null) return existing;
      const state = await planState(userId, now, transaction);
      if (!state.plan.features.includes(feature)) {
        refusedByPlan = true;
        throw planRefusal(feature);
      }
      const [reservations, artifacts] = await Promise.all([
        transaction.aiReservation.aggregate({ where: { userId, expiresAt: { gt: now } }, _count: { _all: true }, _sum: { credits: true } }),
        transaction.aiArtifact.aggregate({ where: { userId, status: { in: ["queued", "running"] }, updatedAt: { gt: new Date(now.getTime() - pendingArtifactLifetimeMs) } }, _count: { _all: true }, _sum: { credits: true } }),
      ]);
      const inFlight = reservations._count._all + artifacts._count._all;
      const maximum = maximumAiCallsInFlight();
      if (inFlight >= maximum) {
        throw new AiAccessError("busy", `You already have ${inFlight} AI ${inFlight === 1 ? "request" : "requests"} in progress, and ${maximum} can run at once. Wait for ${inFlight === 1 ? "it" : "one"} to finish, then try again.`, feature);
      }
      const left = Math.max(0, state.creditsLeft - (reservations._sum.credits ?? 0) - (artifacts._sum.credits ?? 0));
      if (left < credits) throw creditsRefusal(feature, credits, left, state);
      return claim(transaction);
    }, { maxWait: 10_000, timeout: 15_000 });
  } finally {
    // Outside the transaction, which may have rolled back.
    if (refusedByPlan) await recordUsageEvent(userId, "studio_feature_used", { feature, value: 0 });
  }
}

/**
 * Holds a place and the credits for one AI call made now (an answer). Release it when the call
 * ends, after charging; a reservation that is never released expires after ten minutes.
 */
export async function reserveAiCall(userId: string, feature: AiFeature, credits: number): Promise<{ release: () => Promise<void> }> {
  const now = new Date();
  const reservation = await claimAiCall(userId, feature, credits, (transaction) => transaction.aiReservation.create({
    data: { userId, feature, credits, expiresAt: new Date(now.getTime() + reservationLifetimeMs) },
    select: { id: true },
  }), now);
  return { release: async () => { await db.aiReservation.deleteMany({ where: { id: reservation.id } }); } };
}

/** Removes expired reservations; they already no longer count. */
export function expiredAiReservations(now: Date) {
  return { expiresAt: { lt: now } };
}

/** Records a completed action against the reader's credits. Failed provider calls are never charged. */
export async function chargeCredits(userId: string, feature: AiFeature, credits: number, tokens: { input?: number; output?: number } = {}): Promise<void> {
  await db.aiUsage.create({ data: { userId, feature, credits, inputTokens: tokens.input ?? 0, outputTokens: tokens.output ?? 0 } });
  await recordUsageEvent(userId, "studio_feature_used", { feature });
}

/** Publishes a reserved artifact and its charge together, under the same lock as new claims. */
export async function completeAiCall<T>(userId: string, feature: AiFeature, credits: number, tokens: { input?: number; output?: number } | undefined, complete: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const result = await db.$transaction(async (transaction) => {
    await transaction.$executeRaw`UPDATE "User" SET "sessionVersion" = "sessionVersion" WHERE "id" = ${userId}`;
    const completed = await complete(transaction);
    await transaction.aiUsage.create({ data: { userId, feature, credits, inputTokens: tokens?.input ?? 0, outputTokens: tokens?.output ?? 0 } });
    return completed;
  }, { maxWait: 10_000, timeout: 15_000 });
  await recordUsageEvent(userId, "studio_feature_used", { feature });
  return result;
}

/** An administrator's grant: the plan applies until changed, with calendar-month credits. A Stripe subscription is left to Stripe. */
export async function grantPlan(userId: string, planId: string): Promise<void> {
  if (!isPlanId(planId)) throw new Error("Unknown plan");
  const existing = await db.subscription.findUnique({ where: { userId } });
  if (existing?.source === "stripe" && activeStatuses.has(existing.status)) {
    throw new Error("This account pays through Stripe; change the plan in Stripe instead");
  }
  await db.subscription.upsert({
    where: { userId },
    create: { userId, plan: planId, status: "active", source: "admin" },
    update: { plan: planId, status: "active", source: "admin", stripeSubscriptionId: null, currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false },
  });
  await recordUpgrade(userId, existing && activeStatuses.has(existing.status) ? existing.plan : "free", planId);
}
