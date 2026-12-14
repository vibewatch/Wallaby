import { describe, expect, it } from "vitest";

import { questionTerms, rankParagraphs } from "@/lib/ai/library";
import { translationBatches } from "@/lib/ai/translation";

describe("questionTerms", () => {
  it("keeps the words a question is about, stemmed", () => {
    expect(questionTerms("What did I save about the tides and volcanic eruptions?")).toEqual(["tide", "volcan", "eruption"]);
  });

  it("splits Chinese into two-character pieces", () => {
    expect(questionTerms("潮汐的原因")).toEqual(["潮汐", "汐的", "的原", "原因"]);
  });
});

describe("rankParagraphs", () => {
  const entry = (id: string, title: string, paragraphs: string[]) => ({ id, title, url: `https://example.com/${id}`, domainName: null, content: paragraphs.map((text) => `<p>${text}</p>`).join("") });

  it("puts paragraphs with the question's words first, then their neighbours", () => {
    const ranked = rankParagraphs([
      entry("a", "Tides", ["Why tides happen.", "The moon pulls the sea.", "Unrelated harbour notes."]),
      entry("b", "Bread", ["Flour and water.", "Tides of customers."]),
    ], questionTerms("Why do tides happen?"));
    expect(ranked.map((item) => `${item.entryId}#${item.paragraph}`).slice(0, 2)).toEqual(["a#0", "b#1"]);
    // "The moon pulls the sea." shares no word with the question but sits beside the best match, in an article titled for it.
    expect(ranked.map((item) => `${item.entryId}#${item.paragraph}`)[2]).toBe("a#1");
  });

  it("finds nothing when no word matches", () => {
    expect(rankParagraphs([entry("a", "Tides", ["The moon pulls the sea."])], questionTerms("football results"))).toEqual([]);
  });
});

describe("translationBatches", () => {
  it("keeps paragraphs in order, in batches under the limit", () => {
    expect(translationBatches(["aaaa", "bbbb", "cc", "dddddddddd", "e"], 8)).toEqual([["aaaa", "bbbb"], ["cc"], ["dddddddddd"], ["e"]]);
  });
});
