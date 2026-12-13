import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { blockText, rangeForTextOffsets, readableBlocks } from "@/lib/ai/blocks";

describe("read-along ranges", () => {
  const { document } = new JSDOM(`<div><p>  The <em>quick</em>
    brown   fox, <a href="#">jumps</a> over.</p><ul><li><p>Nested item</p></li></ul></div>`).window;

  it("maps word offsets in the collapsed text back to the DOM", () => {
    const [paragraph] = readableBlocks(document.body);
    const text = blockText(paragraph);
    expect(text).toBe("The quick brown fox, jumps over.");
    for (const word of ["The", "quick", "brown", "fox", "jumps", "over"]) {
      const start = text.indexOf(word);
      expect(rangeForTextOffsets(paragraph, start, start + word.length)?.toString()).toBe(word);
    }
    // A span crossing elements and collapsed whitespace keeps one space between words.
    const start = text.indexOf("quick");
    expect(rangeForTextOffsets(paragraph, start, text.indexOf(" over"))?.toString().replace(/\s+/g, " ")).toBe("quick brown fox, jumps");
  });

  it("reads nested blocks as part of their outer block and rejects empty spans", () => {
    const blocks = readableBlocks(document.body);
    expect(blocks.map(blockText)).toEqual(["The quick brown fox, jumps over.", "Nested item"]);
    expect(rangeForTextOffsets(blocks[0], 4, 4)).toBeNull();
    expect(rangeForTextOffsets(blocks[0], 500, 504)).toBeNull();
  });
});
