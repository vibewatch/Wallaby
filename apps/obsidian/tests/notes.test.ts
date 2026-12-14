import { describe, expect, it } from "vitest";

import { mergeFrontMatter, noteContent, noteName, splitFrontMatter } from "../src/notes";

const exported = (quote: string) => `---
title: "Tides"
tags: ["sea"]
wallaby: "https://read.example/entries/e1"
---

# Tides

> ${quote}

[Open in Wallaby](https://read.example/entries/e1#annotation-a1)
`;

describe("the managed region", () => {
  it("writes a new note with the front matter first and the highlights between the markers", () => {
    expect(noteContent(null, exported("Twice a day"))).toBe(`---
title: "Tides"
tags: ["sea"]
wallaby: "https://read.example/entries/e1"
---

%% wallaby:begin %%
# Tides

> Twice a day

[Open in Wallaby](https://read.example/entries/e1#annotation-a1)
%% wallaby:end %%
`);
  });

  it("replaces only the region, keeping what the reader wrote around it", () => {
    const first = noteContent(null, exported("Twice a day"));
    const edited = first.replace("%% wallaby:begin %%", "My thoughts before.\n\n%% wallaby:begin %%") + "\n## Later\n\nMore of mine.\n";
    const updated = noteContent(edited, exported("A spring tide"));
    expect(updated).toContain("My thoughts before.\n\n%% wallaby:begin %%\n# Tides\n\n> A spring tide");
    expect(updated).not.toContain("Twice a day");
    expect(updated.endsWith("%% wallaby:end %%\n\n## Later\n\nMore of mine.\n")).toBe(true);
    expect(noteContent(updated, exported("A spring tide"))).toBe(updated);
  });

  it("adds the region at the end when the markers were removed", () => {
    const updated = noteContent("Just my notes.\n", exported("Twice a day"));
    expect(updated.startsWith("---\ntitle: \"Tides\"")).toBe(true);
    expect(updated).toContain("Just my notes.\n\n%% wallaby:begin %%\n# Tides");
  });

  it("empties the region when the article has no highlights left", () => {
    const updated = noteContent(noteContent(null, exported("Twice a day")), "---\ntitle: \"Tides\"\n---\n\n");
    expect(updated).toContain("%% wallaby:begin %%\n%% wallaby:end %%");
  });
});

describe("front matter", () => {
  it("splits a note into front matter and body", () => {
    expect(splitFrontMatter("---\na: 1\n---\nBody")).toEqual({ frontMatter: "a: 1", body: "Body" });
    expect(splitFrontMatter("No front matter\n---\n")).toEqual({ frontMatter: null, body: "No front matter\n---\n" });
  });

  it("updates Wallaby's properties in place and keeps the reader's own", () => {
    const mine = "title: \"Old title\"\nstatus: reading\naliases:\n  - Tide notes\ntags: [\"old\"]";
    const wallaby = "title: \"Tides\"\ntags:\n  - sea\n  - moon\nwallaby: \"https://read.example/entries/e1\"";
    expect(mergeFrontMatter(mine, wallaby)).toBe("title: \"Tides\"\nstatus: reading\naliases:\n  - Tide notes\ntags:\n  - sea\n  - moon\nwallaby: \"https://read.example/entries/e1\"");
    expect(mergeFrontMatter(null, wallaby)).toBe(wallaby);
    expect(mergeFrontMatter(mine, null)).toBe(mine);
  });
});

describe("note names", () => {
  it("leaves out characters file systems and links can't take", () => {
    expect(noteName("Why: the [moon] / tides? #1")).toBe("Why the moon tides 1");
    expect(noteName("...")).toBe("Untitled");
    expect(noteName("x".repeat(200))).toHaveLength(120);
  });
});
