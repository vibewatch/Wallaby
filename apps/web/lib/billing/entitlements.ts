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
export function calendarPeriod(now = new Date()): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

export async function planState(userId: string, now = new Date()): Promise<PlanState> {
  const subscription = await db.subscription.findUnique({ where: { userId } });
  const storedPlan = plans[isPlanId(subscription?.plan) ? subscription.plan : "free"];
  const inForce = Boolean(subscription && activeStatuses.has(subscription.status)
    && (subscription.source !== "stripe" || !subscription.currentPeriodEnd || subscription.currentPeriodEnd > new Date(now.getTime() - 3 * 86_400_000)));
  const plan = inForce ? storedPlan : plans.free;
  const stripePeriod = subscription?.source === "stripe" && subscription.currentPeriodStart && subscription.currentPeriodEnd
    && subscription.currentPeriodStart <= now && now < subscription.currentPeriodEnd;
  const period = stripePeriod
    ? { start: subscription.currentPeriodStart!, end: subscription.currentPeriodEnd! }
    : calendarPeriod(now);
  const used = await db.aiUsage.aggregate({ where: { userId, createdAt: { gte: period.start, lt: period.end } }, _sum: { credits: true } });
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

/** Why an AI action cannot run: no plan includes it for this reader, or the period's credits are spent. */
export class AiAccessError extends Error {
  constructor(readonly reason: "plan" | "credits" | "unavailable", message: string, readonly feature: AiFeature) {
    super(message);
    this.name = "AiAccessError";
  }
}

/** Throws unless the reader's plan includes the feature and has the credits for it. */
export async function assertEntitled(userId: string, feature: AiFeature, credits: number): Promise<PlanState> {
  const state = await planState(userId);
  if (!state.plan.features.includes(feature)) {
    // A refused attempt still says which feature drew the reader to Studio.
    await recordUsageEvent(userId, "studio_feature_used", { feature, value: 0 });
    throw new AiAccessError("plan", `${featureLabels[feature]} come with Wallaby ${planFor(feature).name}.`, feature);
  }
  if (state.creditsLeft < credits) {
    throw new AiAccessError("credits", `This needs ${credits} credits and ${state.creditsLeft} are left this period. Credits renew on ${state.periodEnd.toISOString().slice(0, 10)}.`, feature);
  }
  return state;
}

/** Records a completed action against the reader's credits. Failed provider calls are never charged. */
export async function chargeCredits(userId: string, feature: AiFeature, credits: number, tokens: { input?: number; output?: number } = {}): Promise<void> {
  await db.aiUsage.create({ data: { userId, feature, credits, inputTokens: tokens.input ?? 0, outputTokens: tokens.output ?? 0 } });
  await recordUsageEvent(userId, "studio_feature_used", { feature });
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
