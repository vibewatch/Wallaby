/**
 * The language parallel translations are written in. A reader can choose it; until they do it
 * follows their interface language, and an English interface (where translating into English
 * would be pointless) falls back to Simplified Chinese.
 */
export const fallbackTranslationLanguage = "zh-CN";

/** BCP 47 tags as readers and apps send them: `zh-CN`, `pt-BR`, `es`, `zh-Hant-TW`. */
const languageTag = /^[a-z]{2,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\d{3}))?$/i;

/** The tag in its canonical case (`zh-cn` → `zh-CN`), or null when it is not a language tag. */
export function normalizeLanguage(value: unknown): string | null {
  if (typeof value !== "string" || !languageTag.test(value.trim())) return null;
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null;
  } catch {
    return null;
  }
}

/** The language's English name for prompts and labels: `zh-CN` → "Chinese (China)". */
export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** The reader's translation language from their stored preferences. */
export function translationLanguage(preference: { translationLanguage?: string | null; language?: string | null } | null | undefined): string {
  const chosen = normalizeLanguage(preference?.translationLanguage);
  if (chosen) return chosen;
  const interfaceLanguage = normalizeLanguage(preference?.language);
  return interfaceLanguage && !interfaceLanguage.toLowerCase().startsWith("en") ? interfaceLanguage : fallbackTranslationLanguage;
}

/** The `translationLanguage` field of `GET /api/preferences`. */
export function translationLanguagePreference(preference: { translationLanguage?: string | null; language?: string | null } | null | undefined): { translationLanguage: string } {
  return { translationLanguage: translationLanguage(preference) };
}

/** The languages offered in settings and the reader; the API accepts any language tag. */
export const translationLanguageChoices = ["zh-CN", "zh-TW", "ja", "ko", "es", "fr", "de", "it", "pt-BR", "ru", "ar", "hi", "en"] as const;
