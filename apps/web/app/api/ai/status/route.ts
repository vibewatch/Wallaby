import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { availableFeatures } from "@/lib/ai/availability";
import { planState } from "@/lib/billing/entitlements";
import { aiFeatures, featureCredits, translationCreditUnit } from "@/lib/billing/plans";
import { apiRoute } from "@/lib/api";

/**
 * The reader's plan, credits, and, per AI feature, whether their plan includes it, whether this
 * instance can run it, and what one use costs (a translation costs that per `perCharacters`).
 */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const [state, available] = [await planState(userId), availableFeatures()];
  return Response.json({
    plan: state.plan.id,
    status: state.status,
    credits: { monthly: state.plan.monthlyCredits, used: state.creditsUsed, left: state.creditsLeft, renewsAt: state.periodEnd.toISOString() },
    features: Object.fromEntries(aiFeatures.map((feature) => [feature, {
      included: state.plan.features.includes(feature),
      available: available[feature],
      credits: featureCredits[feature],
      ...(feature === "translation" ? { perCharacters: translationCreditUnit } : {}),
    }])),
  });
}

export const GET = apiRoute(handleGET);
