import Stripe from "stripe";

import { db } from "@/lib/db";
import { activeStatuses } from "@/lib/billing/entitlements";
import { isPlanId, type PlanId } from "@/lib/billing/plans";
import { recordUpgrade } from "@/lib/usage";

type StripeConfig = { secretKey: string; webhookSecret: string; prices: Partial<Record<Exclude<PlanId, "free">, string>> };

function setting(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

/** Stripe is optional: without a key and a webhook secret, plans are granted by an administrator. */
export function stripeConfiguration(): StripeConfig | null {
  const secretKey = setting("STRIPE_SECRET_KEY");
  const webhookSecret = setting("STRIPE_WEBHOOK_SECRET");
  if (!secretKey || !webhookSecret) return null;
  return { secretKey, webhookSecret, prices: { plus: setting("STRIPE_PRICE_PLUS"), pro: setting("STRIPE_PRICE_PRO") } };
}

let client: { key: string; stripe: Stripe } | null = null;
function stripeClient(config: StripeConfig): Stripe {
  if (client?.key !== config.secretKey) client = { key: config.secretKey, stripe: new Stripe(config.secretKey, { appInfo: { name: "Wallaby" } }) };
  return client.stripe;
}

function requireConfiguration(): StripeConfig {
  const config = stripeConfiguration();
  if (!config) throw new Error("Billing is not set up on this instance");
  return config;
}

/** The Stripe customer for a reader, created once and remembered on their subscription row. */
async function customerFor(stripe: Stripe, user: { id: string; email?: string | null; name?: string | null }): Promise<string> {
  const existing = await db.subscription.findUnique({ where: { userId: user.id }, select: { stripeCustomerId: true } });
  if (existing?.stripeCustomerId) return existing.stripeCustomerId;
  const customer = await stripe.customers.create({ email: user.email ?? undefined, name: user.name ?? undefined, metadata: { wallabyUserId: user.id } });
  await db.subscription.upsert({
    where: { userId: user.id },
    create: { userId: user.id, stripeCustomerId: customer.id },
    update: { stripeCustomerId: customer.id },
  });
  return customer.id;
}

/** A Stripe Checkout page for a plan; the webhook, not the redirect, changes the plan. */
export async function createCheckoutSession(user: { id: string; email?: string | null; name?: string | null }, planId: PlanId, origin: string): Promise<string> {
  const config = requireConfiguration();
  if (planId === "free") throw new Error("The free plan needs no checkout");
  const price = config.prices[planId];
  if (!price) throw new Error(`No Stripe price is set for ${planId}`);
  const stripe = stripeClient(config);
  const customer = await customerFor(stripe, user);
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer,
    client_reference_id: user.id,
    line_items: [{ price, quantity: 1 }],
    subscription_data: { metadata: { wallabyUserId: user.id } },
    allow_promotion_codes: true,
    success_url: `${origin}/entries/plans?checkout=success`,
    cancel_url: `${origin}/entries/plans?checkout=cancelled`,
  });
  if (!session.url) throw new Error("Stripe did not return a checkout page");
  return session.url;
}

/** Stripe's Customer Portal, where a subscriber changes or cancels their plan and updates payment details. */
export async function createPortalSession(userId: string, origin: string): Promise<string> {
  const config = requireConfiguration();
  const subscription = await db.subscription.findUnique({ where: { userId }, select: { stripeCustomerId: true } });
  if (!subscription?.stripeCustomerId) throw new Error("There is no billing account to manage yet");
  const session = await stripeClient(config).billingPortal.sessions.create({ customer: subscription.stripeCustomerId, return_url: `${origin}/entries/plans` });
  return session.url;
}

/** Verifies a webhook's signature against the raw body; throws when it does not match. */
export function verifyWebhook(payload: string, signature: string | null): Stripe.Event {
  const config = requireConfiguration();
  if (!signature) throw new Error("Missing Stripe-Signature header");
  return stripeClient(config).webhooks.constructEvent(payload, signature, config.webhookSecret);
}

export function planForPrice(priceId: string | undefined, prices = stripeConfiguration()?.prices ?? {}): PlanId | null {
  if (!priceId) return null;
  for (const [plan, price] of Object.entries(prices)) if (price === priceId && isPlanId(plan)) return plan;
  return null;
}

type SubscriptionSnapshot = Pick<Stripe.Subscription, "id" | "status" | "customer" | "metadata" | "cancel_at_period_end" | "items">;

/**
 * Stores a Stripe subscription as the reader's plan. Events can arrive out of order, so callers pass
 * the subscription as Stripe holds it now, not as the event described it.
 */
export async function syncSubscription(subscription: SubscriptionSnapshot, prices = stripeConfiguration()?.prices ?? {}): Promise<string | null> {
  const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
  const owner = subscription.metadata?.wallabyUserId
    ? await db.user.findUnique({ where: { id: subscription.metadata.wallabyUserId }, select: { id: true } })
    : await db.subscription.findUnique({ where: { stripeCustomerId: customerId }, select: { userId: true } }).then((row) => row && { id: row.userId });
  if (!owner) return null;
  const item = subscription.items.data[0];
  const plan = planForPrice(item?.price.id, prices) ?? "free";
  const period = item ? { currentPeriodStart: new Date(item.current_period_start * 1_000), currentPeriodEnd: new Date(item.current_period_end * 1_000) } : { currentPeriodStart: null, currentPeriodEnd: null };
  const data = {
    plan,
    status: subscription.status,
    source: "stripe",
    stripeCustomerId: customerId,
    stripeSubscriptionId: subscription.id,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    ...period,
  };
  const previous = await db.subscription.findUnique({ where: { userId: owner.id }, select: { plan: true, status: true } });
  await db.subscription.upsert({ where: { userId: owner.id }, create: { userId: owner.id, ...data }, update: data });
  if (activeStatuses.has(data.status)) await recordUpgrade(owner.id, previous && activeStatuses.has(previous.status) ? previous.plan : "free", plan);
  return owner.id;
}

const subscriptionEvents = new Set(["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed"]);

/** Applies a verified webhook event. Returns the reader it changed, if any. */
export async function handleStripeEvent(event: Stripe.Event, retrieve: (id: string) => Promise<SubscriptionSnapshot> = (id) => stripeClient(requireConfiguration()).subscriptions.retrieve(id)): Promise<string | null> {
  let subscriptionId: string | null = null;
  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.mode === "subscription" && session.subscription) subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
  } else if (subscriptionEvents.has(event.type)) {
    subscriptionId = (event.data.object as Stripe.Subscription).id;
  }
  if (!subscriptionId) return null;
  return syncSubscription(await retrieve(subscriptionId));
}
