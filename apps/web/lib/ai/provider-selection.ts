/**
 * Which text provider the environment selects. Dependency-free, because the production
 * configuration check (loaded by next.config.ts) uses it too.
 */
export const textProviderIds = ["anthropic", "azure-openai", "openai"] as const;
export type TextProviderId = (typeof textProviderIds)[number];

type Environment = Record<string, string | undefined>;
const value = (env: Environment, name: string) => env[name]?.trim() || "";

/** The provider WALLABY_AI_PROVIDER names when it is complete, else the first one configured; null when none is. */
export function selectedTextProvider(env: Environment = process.env): TextProviderId | null {
  const chosen = value(env, "WALLABY_AI_PROVIDER").toLowerCase();
  const ready: Record<TextProviderId, boolean> = {
    anthropic: Boolean(value(env, "ANTHROPIC_API_KEY") || value(env, "ANTHROPIC_AUTH_TOKEN")),
    "azure-openai": Boolean(value(env, "AZURE_OPENAI_ENDPOINT") && (value(env, "AZURE_OPENAI_DEPLOYMENT") || value(env, "WALLABY_AI_MODEL"))),
    openai: Boolean(value(env, "OPENAI_API_KEY") && value(env, "WALLABY_AI_MODEL")),
  };
  if (chosen) return (textProviderIds as readonly string[]).includes(chosen) && ready[chosen as TextProviderId] ? chosen as TextProviderId : null;
  return textProviderIds.find((id) => ready[id]) ?? null;
}
