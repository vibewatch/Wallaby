import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { rangeFromSelector, rangeSelectors, selectorFromRange } from "@/lib/range-selectors";

const windows: JSDOM["window"][] = [];

function article(html: string) {
  const { window } = new JSDOM(`<body>${html}</body>`);
  windows.push(window);
  return { document: window.document, root: window.document.body };
}

afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

describe("range selectors", () => {
  it("round-trips a range across elements", () => {
    const { document, root } = article("<p>First <em>bold</em> words</p><p>Second paragraph</p>");
    const range = document.createRange();
    range.setStart(root.querySelector("em")!.firstChild!, 1);
    range.setEnd(root.querySelectorAll("p")[1].firstChild!, 6);
    const selector = selectorFromRange(root, range);
    expect(selector).toEqual({ start: "0/1/0", startOffset: 1, end: "1/0", endOffset: 6 });
    expect(rangeFromSelector(document, root, selector)?.toString()).toBe("old wordsSecond");
  });

  it("rejects offsets past the end of their node", () => {
    const { document, root } = article("<p>Short</p>");
    expect(rangeFromSelector(document, root, { start: "0/0", startOffset: 0, end: "0/0", endOffset: 6 })).toBeNull();
    expect(rangeFromSelector(document, root, { start: "0", startOffset: 2, end: "0/0", endOffset: 3 })).toBeNull();
  });

  it("rejects paths that no longer lead to a node, and empty ranges", () => {
    const { document, root } = article("<p>Short</p>");
    expect(rangeFromSelector(document, root, { start: "3/0", startOffset: 0, end: "0/0", endOffset: 2 })).toBeNull();
    expect(rangeFromSelector(document, root, { start: " 0/0", startOffset: 0, end: "0/0", endOffset: 2 })).toBeNull();
    expect(rangeFromSelector(document, root, { start: "0/-1", startOffset: 0, end: "0/0", endOffset: 2 })).toBeNull();
    expect(rangeFromSelector(document, root, { start: "0/0", startOffset: 2, end: "0/0", endOffset: 2 })).toBeNull();
  });

  it("keeps only well-formed stored selectors", () => {
    const good = { start: "0/0", startOffset: 0, end: "0/0", endOffset: 2 };
    expect(rangeSelectors([good, null, { ...good, startOffset: 1.5 }, { ...good, end: 3 }])).toEqual([good]);
    expect(rangeSelectors("nope")).toEqual([]);
  });
});
