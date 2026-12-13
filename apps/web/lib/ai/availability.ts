import type { AiFeature } from "@/lib/billing/plans";
import { claudeConfigured } from "@/lib/ai/claude";
import { imageSettings } from "@/lib/ai/images";
import { speechSettings } from "@/lib/ai/speech";

/** Which features this instance can run: each needs its providers configured. */
export function availableFeatures(): Record<AiFeature, boolean> {
  const claude = claudeConfigured();
  const speech = Boolean(speechSettings());
  return {
    summary: claude,
    ask: claude,
    studio: claude,
    narration: speech,
    audio_overview: claude && speech,
    illustration: claude && Boolean(imageSettings()),
  };
}
