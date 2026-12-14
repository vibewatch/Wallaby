/**
 * Wallaby Studio plans: what each plan unlocks and how many credits it includes each period.
 * The catalog is code, not data, so a plan's promise cannot drift from what the server enforces.
 */
export const planIds = ["free", "plus", "pro"] as const;
export type PlanId = (typeof planIds)[number];

export const aiFeatures = ["summary", "ask", "library_ask", "studio", "translation", "narration", "audio_overview", "briefing", "illustration"] as const;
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
    highlights: ["Save, read, highlight, and tag", "Listen with your browser's voices: queue, resume, sleep timer, offline, and background playback", "Apps, RSS feeds, newsletters, PDF upload, import and export"],
  },
  plus: {
    id: "plus",
    name: "Plus",
    tagline: "A reading assistant that cites your sources",
    priceUsd: 8,
    monthlyCredits: 1_000,
    features: ["summary", "ask", "library_ask", "studio", "translation", "narration"],
    highlights: ["Summaries and questions for every article", "Ask an article, a notebook, or your whole library, with citations", "Parallel translations, paragraph by paragraph", "Notebooks with briefing docs, study guides, FAQs, timelines, and mind maps", "A natural English voice that reads along word by word, on your device"],
  },
  pro: {
    id: "pro",
    name: "Pro",
    tagline: "Turn what you read into listening and pictures",
    priceUsd: 16,
    monthlyCredits: 4_000,
    features: ["summary", "ask", "library_ask", "studio", "translation", "narration", "audio_overview", "briefing", "illustration"],
    highlights: ["Everything in Plus", "Audio overviews: a two-host podcast about your sources", "A daily briefing: a short episode about what you saved", "Illustrations drawn from an article", "Four times the monthly credits"],
  },
};

export const featureLabels: Record<AiFeature, string> = {
  summary: "Summaries",
  ask: "Ask",
  library_ask: "Library questions",
  studio: "Studio documents",
  translation: "Parallel translations",
  narration: "Natural voice",
  audio_overview: "Audio overviews",
  briefing: "Daily briefings",
  illustration: "Illustrations",
};

/**
 * Credits one action costs. The natural voice runs on the reader's own device, so it costs nothing
 * once included; an audio overview, and the daily briefing made like one, pay only for the script.
 * Asking the library costs what asking an article does: retrieval is the database's full-text
 * index, not the provider. A translation costs this much per `translationCreditUnit` characters.
 */
export const featureCredits: Record<AiFeature, number> = {
  summary: 3,
  ask: 2,
  library_ask: 2,
  studio: 10,
  translation: 2,
  narration: 0,
  audio_overview: 20,
  briefing: 20,
  illustration: 15,
};

/** Translations are billed in steps of this many characters of article text. */
export const translationCreditUnit = 5_000;

/** What translating this much text costs: 2 credits per 5,000 characters, at least 2. */
export function translationCredits(characters: number): number {
  return featureCredits.translation * Math.max(1, Math.ceil(characters / translationCreditUnit));
}

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (planIds as readonly string[]).includes(value);
}

/** The cheapest plan that includes a feature, for upgrade prompts. */
export function planFor(feature: AiFeature): Plan {
  return plans.plus.features.includes(feature) ? plans.plus : plans.pro;
}
