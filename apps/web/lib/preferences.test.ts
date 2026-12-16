import { describe, expect, it } from "vitest";

import { parseLetterSpacing, parseLibraryLayout, parseReaderFont, parseReaderTint, readerFontFamily, sanitizeReaderCss } from "./preferences";

describe("library layout preference", () => {
  it("accepts the list and grid layouts and falls back to the list", () => {
    expect(parseLibraryLayout("grid")).toBe("grid");
    expect(parseLibraryLayout("list")).toBe("list");
    expect(parseLibraryLayout("masonry")).toBe("list");
    expect(parseLibraryLayout(null)).toBe("list");
  });
});

describe("reader CSS preferences", () => {
  it("normalizes a declaration list that can be scoped to article content", () => {
    expect(sanitizeReaderCss(" letter-spacing: .02em; text-align: justify ")).toBe("letter-spacing: .02em; text-align: justify;");
    expect(sanitizeReaderCss("  ")).toBeNull();
  });

  it("rejects selectors, markup escapes, and external resource loads", () => {
    expect(() => sanitizeReaderCss("body { display: none }")).toThrow("declarations only");
    expect(() => sanitizeReaderCss("background: url(https://tracker.example/pixel)")).toThrow("external resources");
    expect(() => sanitizeReaderCss("color: red;</style><script>alert(1)</script>")).toThrow("declarations only");
    // A CSS escape spells url( without the letters.
    expect(() => sanitizeReaderCss("background: \\75rl(//tracker.example/pixel)")).toThrow("external resources");
  });
});

describe("dyslexia-friendly reader options", () => {
  it("accepts the bundled typefaces and falls back to sans serif", () => {
    expect(parseReaderFont("dyslexic")).toBe("dyslexic");
    expect(parseReaderFont("hyperlegible")).toBe("hyperlegible");
    expect(parseReaderFont("comic")).toBe("sans");
    expect(readerFontFamily("serif")).toBe("var(--reader-font-serif)");
    expect(readerFontFamily("unknown")).toBe("var(--reader-font-sans)");
  });

  it("accepts the tints and falls back to none", () => {
    expect(parseReaderTint("cream")).toBe("cream");
    expect(parseReaderTint("red")).toBe("none");
    expect(parseReaderTint(undefined)).toBe("none");
  });

  it("keeps letter spacing between 0 and 0.3 em", () => {
    expect(parseLetterSpacing("0.12")).toBe(0.12);
    expect(parseLetterSpacing(0.5)).toBe(0.3);
    expect(parseLetterSpacing("-1")).toBe(0);
    expect(parseLetterSpacing("wide")).toBe(0);
    expect(parseLetterSpacing("")).toBe(0);
  });
});
