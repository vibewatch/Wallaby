import { describe, expect, it } from "vitest";

import { languageName, normalizeLanguage, translationLanguage } from "@/lib/translation-language";

describe("translation language", () => {
  it("accepts language tags in any case and rejects the rest", () => {
    expect(normalizeLanguage("zh-cn")).toBe("zh-CN");
    expect(normalizeLanguage("zh-hant-tw")).toBe("zh-Hant-TW");
    expect(normalizeLanguage("Chinese")).toBeNull();
    expect(normalizeLanguage(42)).toBeNull();
  });

  it("follows the reader's choice, then a non-English interface language, then Chinese", () => {
    expect(translationLanguage({ translationLanguage: "ja", language: "fr" })).toBe("ja");
    expect(translationLanguage({ language: "fr" })).toBe("fr");
    expect(translationLanguage({ language: "en" })).toBe("zh-CN");
    expect(translationLanguage(null)).toBe("zh-CN");
  });

  it("names languages in English", () => {
    expect(languageName("es")).toBe("Spanish");
  });
});
