import { availableFeatures } from "@/lib/ai/availability";
import { artifactLabels, type ArtifactKind } from "@/lib/ai/artifacts";
import { loadThread, type AskTarget, type CitedSource } from "@/lib/ai/ask";
import { studioDocuments, studioKinds } from "@/lib/ai/prompts";
import { serializeArtifact } from "@/lib/ai/serialize";
import { planState, type PlanState } from "@/lib/billing/entitlements";
import { featureCredits, featureLabels, planFor, type AiFeature } from "@/lib/billing/plans";
import { db } from "@/lib/db";

export type FeatureAccess = { included: boolean; available: boolean; planName: string };

/** What the pages need to show Studio features: the reader's plan and, per feature, whether it can run. */
export async function studioContext(userId: string): Promise<{ state: PlanState; access: Record<AiFeature, FeatureAccess> }> {
  const state = await planState(userId);
  const available = availableFeatures();
  const access = Object.fromEntries(Object.entries(available).map(([feature, isAvailable]) => [feature, {
    available: isAvailable,
    included: state.plan.features.includes(feature as AiFeature),
    planName: planFor(feature as AiFeature).name,
  }])) as Record<AiFeature, FeatureAccess>;
  return { state, access };
}

const kindDescriptions: Partial<Record<ArtifactKind, string>> = {
  audio_overview: "Two hosts talk through the sources",
  illustration: "A picture of the article's central idea",
};

/** The Studio tiles, in the order they appear. */
export function studioOptions(access: Record<AiFeature, FeatureAccess>) {
  const kinds: ArtifactKind[] = [...studioKinds, "audio_overview", "illustration"];
  return kinds.map((kind) => {
    const feature: Exclude<AiFeature, "narration"> = kind === "audio_overview" || kind === "illustration" ? kind : "studio";
    return {
      kind,
      label: artifactLabels[kind],
      description: kind in studioDocuments ? studioDocuments[kind as keyof typeof studioDocuments].description : kindDescriptions[kind] ?? "",
      credits: featureCredits[feature],
      feature,
      featureLabel: featureLabels[feature],
      access: access[feature],
    };
  });
}

export async function studioArtifacts(userId: string, target: AskTarget, kinds?: string[]) {
  const artifacts = await db.aiArtifact.findMany({
    where: { userId, entryId: target.entryId ?? null, notebookId: target.notebookId ?? null, ...(kinds ? { kind: { in: kinds } } : {}) },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return artifacts.map(serializeArtifact);
}

export async function threadMessages(userId: string, target: AskTarget) {
  const thread = await loadThread(userId, target);
  return (thread?.messages ?? []).map((message) => ({
    id: message.id,
    role: message.role === "user" ? "user" as const : "assistant" as const,
    content: message.content,
    sources: Array.isArray(message.sources) ? message.sources as CitedSource[] : [],
  }));
}
