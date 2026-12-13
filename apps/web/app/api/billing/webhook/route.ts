import { apiError } from "@/lib/api";
import { handleStripeEvent, stripeConfiguration, verifyWebhook } from "@/lib/billing/stripe";

/**
 * Stripe's subscription events. The signature is checked against the raw body before anything is
 * read from it; this is the only way a paid plan changes.
 */
export async function POST(request: Request) {
  if (!stripeConfiguration()) return apiError(404, "not_found", "Billing is not set up on this instance");
  const payload = await request.text();
  let event;
  try {
    event = verifyWebhook(payload, request.headers.get("stripe-signature"));
  } catch {
    return apiError(400, "invalid_signature", "The webhook signature did not verify");
  }
  try {
    await handleStripeEvent(event);
  } catch (error) {
    console.error(JSON.stringify({ level: "error", event: "billing.webhook.failed", service: "wallaby", stripeEvent: event.type, errorType: error instanceof Error ? error.name : "UnknownError", timestamp: new Date().toISOString() }));
    // Stripe retries a failed delivery, which is what an unexpected failure needs.
    return apiError(500, "webhook_failed", "The event could not be applied");
  }
  return Response.json({ received: true });
}
