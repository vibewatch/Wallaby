/**
 * Wallaby Studio plans: what each plan unlocks and how many credits it includes each period.
 * The catalog is code, not data, so a plan's promise cannot drift from what the server enforces.
 */
export const planIds = ["free", "plus", "pro"] as const;
export type PlanId = (typeof planIds)[number];

export const aiFeatures = ["summary", "ask", "studio", "narration", "audio_overview", "illustration"] as const;
export type AiFeature = (typeof aiFeatures)[number];

export type Plan = {
  id: PlanId;
  name: string;
  tagline: string;
  /** Monthly price shown on the plans page, in whole US dollars; Stripe holds the real price. */
  priceUsd: number;
  monthlyCredits: number;
  features: readonly AiFeature[];
  highlights: readonly string[];
};

export const plans: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    tagline: "Everything Wallaby does today",
    priceUsd: 0,
    monthlyCredits: 0,
    features: [],
    highlights: ["Save, read, highlight, and tag", "Listen with your browser's voices", "Apps, feeds, import and export"],
  },
  plus: {
    id: "plus",
    name: "Plus",
    tagline: "A reading assistant that cites your sources",
    priceUsd: 8,
    monthlyCredits: 1_000,
    features: ["summary", "ask", "studio", "narration"],
    highlights: ["Summaries and questions for every article", "Ask an article or a notebook, with citations", "Notebooks with briefing docs, study guides, FAQs, timelines, and mind maps", "Natural-voice narration with read-along"],
  },
  pro: {
    id: "pro",
    name: "Pro",
    tagline: "Turn what you read into listening and pictures",
    priceUsd: 16,
    monthlyCredits: 4_000,
    features: ["summary", "ask", "studio", "narration", "audio_overview", "illustration"],
    highlights: ["Everything in Plus", "Audio overviews: a two-host podcast about your sources", "Illustrations drawn from an article", "Four times the monthly credits"],
  },
};

export const featureLabels: Record<AiFeature, string> = {
  summary: "Summaries",
  ask: "Ask",
  studio: "Studio documents",
  narration: "Natural-voice narration",
  audio_overview: "Audio overviews",
  illustration: "Illustrations",
};

/** Credits one action costs; narration is charged by length. */
export const featureCredits: Record<Exclude<AiFeature, "narration">, number> = {
  summary: 3,
  ask: 2,
  studio: 10,
  audio_overview: 40,
  illustration: 15,
};

export function narrationCredits(characters: number): number {
  return Math.max(2, Math.ceil(characters / 1_000));
}

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (planIds as readonly string[]).includes(value);
}

/** The cheapest plan that includes a feature, for upgrade prompts. */
export function planFor(feature: AiFeature): Plan {
  return plans.plus.features.includes(feature) ? plans.plus : plans.pro;
}
