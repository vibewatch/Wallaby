import { describe, expect, it } from "vitest";

import { articleParagraphs, citationPage, paragraphPages } from "@/lib/ai/sources";

describe("paragraph pages", () => {
  const pdf = '<article class="wallaby-pdf"><h2 data-page="1">Tides</h2><p data-page="1">The moon pulls the sea.</p><p data-page="3">Two tides a day.</p></article>';

  it("aligns each readable paragraph with the PDF page it starts on", () => {
    expect(articleParagraphs(pdf)).toHaveLength(3);
    expect(paragraphPages(pdf)).toEqual([1, 1, 3]);
    expect(citationPage(pdf, 2)).toBe(3);
    expect(citationPage(pdf, 9)).toBeNull();
  });

  it("has no pages for web articles", () => {
    expect(paragraphPages("<p>One.</p><p>Two.</p>")).toEqual([null, null]);
  });
});
