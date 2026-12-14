import { describe, expect, it } from "vitest";

import { defaultAnnotationTemplate, escapeMarkdown, markdownFileName, renderAnnotationMarkdown, templateProblems, type MarkdownEntry } from "./annotation-markdown";

const entry: MarkdownEntry = {
  id: "entry1",
  title: "Tides: *why* there are [two]",
  url: "https://example.com/tides (part 1)",
  domain: "example.com",
  authors: ["Ada Lovelace", "Mary \"Moon\" Somerville"],
  tags: ["science", "sea life"],
  savedAt: new Date("2026-12-01T10:00:00Z"),
  publishedAt: null,
};

const highlight = { id: "a1", quote: "The moon pulls the sea.", note: "", color: "yellow", createdAt: new Date("2026-12-02T08:00:00Z") };

describe("highlight Markdown", () => {
  it("renders YAML front matter and block quotes with links back to Wallaby", () => {
    const markdown = renderAnnotationMarkdown(defaultAnnotationTemplate, { entry, highlights: [highlight], origin: "https://read.example/" });
    expect(markdown).toBe([
      "---",
      "title: \"Tides: *why* there are [two]\"",
      "url: \"https://example.com/tides (part 1)\"",
      "author: \"Ada Lovelace, Mary \\\"Moon\\\" Somerville\"",
      "tags: [\"science\",\"sea life\"]",
      "saved: 2026-12-01",
      "wallaby: \"https://read.example/entries/entry1\"",
      "---",
      "",
      "# Tides: \\*why\\* there are \\[two\\]",
      "",
      "> The moon pulls the sea.",
      "",
      "[Open in Wallaby](https://read.example/entries/entry1#annotation-a1)",
      "",
    ].join("\n"));
  });

  it("keeps multi-line notes inside their block quote", () => {
    const template = "---\ntitle: {{title}}\n---\n{{#highlights}}\n> {{quote}}\n>\n> {{note}}\n{{/highlights}}\n";
    const markdown = renderAnnotationMarkdown(template, { entry, highlights: [{ ...highlight, note: "First line\n\n    - second line\r\nthird" }], origin: "https://read.example" });
    expect(markdown.split("---\n")[2]).toBe("> The moon pulls the sea.\n>\n> First line\n>\n> \\- second line\n> third\n");
  });

  it("leaves out lines whose placeholders are all empty", () => {
    const markdown = renderAnnotationMarkdown("{{#highlights}}\n> {{quote}}\n\n{{note}}\n- {{created}}\n{{/highlights}}", { entry, highlights: [{ ...highlight, quote: "" }], origin: "https://read.example" });
    expect(markdown).toBe("- 2026-12-02\n");
  });

  it("repeats the section for every highlight and fills entry placeholders inside it", () => {
    const markdown = renderAnnotationMarkdown("{{#highlights}}{{title}} / {{quote}} ({{color}}, {{highlight_count}})\n{{/highlights}}", {
      entry: { ...entry, title: "Plain" },
      highlights: [highlight, { ...highlight, id: "a2", quote: "Two tides a day.", color: "green" }],
      origin: "https://read.example",
    });
    expect(markdown).toBe("Plain / The moon pulls the sea. (yellow, 2)\nPlain / Two tides a day. (green, 2)\n");
  });

  it("treats values as text, never as template syntax or YAML structure", () => {
    const tricky = { ...entry, title: "{{url}}\n---\nevil: true", tags: ["a\"b"] };
    const markdown = renderAnnotationMarkdown("---\ntitle: {{title}}\ntags: {{tags}}\n---\n# {{title}}\n{{#highlights}}{{/highlights}}", { entry: tricky, highlights: [], origin: "https://read.example" });
    expect(markdown).toBe("---\ntitle: \"{{url}}\\n---\\nevil: true\"\ntags: [\"a\\\"b\"]\n---\n# {{url}}\n\\---\nevil: true\n");
  });

  it("escapes Markdown and Obsidian syntax in text", () => {
    expect(escapeMarkdown("a_b *c* `d` <e> #tag ==mark== %%hide%% $x$ | ~s~ &amp; [l](u)")).toBe("a\\_b \\*c\\* \\`d\\` \\<e\\> \\#tag \\==mark\\== \\%%hide\\%% \\$x\\$ \\| \\~s\\~ \\&amp; \\[l\\](u)");
    expect(escapeMarkdown("1. one\n+ two\n> three\n# four")).toBe("1\\. one\n\\+ two\n\\> three\n\\# four");
    expect(escapeMarkdown("back\\slash and AT&T")).toBe("back\\\\slash and AT&T");
  });

  it("checks templates for unknown and misplaced placeholders", () => {
    expect(templateProblems(defaultAnnotationTemplate)).toEqual([]);
    expect(templateProblems("{{#highlights}}{{quote}}{{/highlights}} {{nope}}")).toEqual(["Unknown placeholder {{nope}}"]);
    expect(templateProblems("{{quote}} {{#highlights}}{{/highlights}}")).toEqual(["{{quote}} can only be used inside the highlights section"]);
    expect(templateProblems("{{title}}")).toEqual(["Use exactly one {{#highlights}} … {{/highlights}} section, after the front matter"]);
    expect(templateProblems("x".repeat(20_001) + "{{#highlights}}{{/highlights}}")).toHaveLength(1);
  });

  it("names files so Obsidian can link to them, without clashes", () => {
    const used = new Set<string>();
    expect(markdownFileName("What is #1? [A/B] test", used)).toBe("What is 1 A B test.md");
    expect(markdownFileName("What is #1? [A/B] test", used)).toBe("What is 1 A B test (2).md");
    expect(markdownFileName("...", used)).toBe("Untitled.md");
  });
});
