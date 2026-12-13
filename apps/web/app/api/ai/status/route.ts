import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { availableFeatures } from "@/lib/ai/availability";
import { planState } from "@/lib/billing/entitlements";
import { aiFeatures } from "@/lib/billing/plans";

/** The reader's plan, credits, and which AI features they can use now. */
export async function GET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const [state, available] = [await planState(userId), availableFeatures()];
  return Response.json({
    plan: state.plan.id,
    status: state.status,
    credits: { monthly: state.plan.monthlyCredits, used: state.creditsUsed, left: state.creditsLeft, renewsAt: state.periodEnd.toISOString() },
    features: Object.fromEntries(aiFeatures.map((feature) => [feature, { included: state.plan.features.includes(feature), available: available[feature] }])),
  });
}
