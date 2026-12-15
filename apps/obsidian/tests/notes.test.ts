import { describe, expect, it } from "vitest";

import { mergeFrontMatter, noteContent, noteEntryId, noteName, splitFrontMatter } from "../src/notes";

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
    expect(noteContent(null, exported("Twice a day"), "e1")).toBe(`---
title: "Tides"
tags: ["sea"]
wallaby: "https://read.example/entries/e1"
wallaby-id: "e1"
---

%% wallaby:begin %%
# Tides

> Twice a day

[Open in Wallaby](https://read.example/entries/e1#annotation-a1)
%% wallaby:end %%
`);
  });

  it("replaces only the region, keeping what the reader wrote around it", () => {
    const first = noteContent(null, exported("Twice a day"), "e1");
    const edited = first.replace("%% wallaby:begin %%", "My thoughts before.\n\n%% wallaby:begin %%") + "\n## Later\n\nMore of mine.\n";
    const updated = noteContent(edited, exported("A spring tide"), "e1");
    expect(updated).toContain("My thoughts before.\n\n%% wallaby:begin %%\n# Tides\n\n> A spring tide");
    expect(updated).not.toContain("Twice a day");
    expect(updated.endsWith("%% wallaby:end %%\n\n## Later\n\nMore of mine.\n")).toBe(true);
    expect(noteContent(updated, exported("A spring tide"), "e1")).toBe(updated);
  });

  it("adds the region at the end when the markers were removed", () => {
    const updated = noteContent("Just my notes.\n", exported("Twice a day"), "e1");
    expect(updated.startsWith("---\ntitle: \"Tides\"")).toBe(true);
    expect(updated).toContain("Just my notes.\n\n%% wallaby:begin %%\n# Tides");
  });

  it("empties the region when the article has no highlights left", () => {
    const updated = noteContent(noteContent(null, exported("Twice a day"), "e1"), "---\ntitle: \"Tides\"\n---\n\n", "e1");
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
  });

  it("keeps names within 200 bytes of UTF-8 without splitting a character", () => {
    const bytes = (text: string) => new TextEncoder().encode(text).length;
    expect(noteName("x".repeat(300))).toBe("x".repeat(200));
    const emoji = noteName("👩‍👩‍👧".repeat(40));
    expect(bytes(emoji)).toBeLessThanOrEqual(200);
    expect(emoji).toBe("👩‍👩‍👧".repeat(Math.floor(200 / bytes("👩‍👩‍👧"))));
    const accents = noteName("é".repeat(150));
    expect(accents).toBe("é".repeat(100));
    expect(noteName(`${"a".repeat(199)}😀`)).toBe("a".repeat(199));
  });

  it("avoids names Windows reserves or changes", () => {
    expect(noteName("CON")).toBe("CON_");
    expect(noteName("nul.txt")).toBe("nul_.txt");
    expect(noteName("Com1")).toBe("Com1_");
    expect(noteName("lpt9.tar.gz")).toBe("lpt9_.tar.gz");
    expect(noteName("Console")).toBe("Console");
    expect(noteName("The end...")).toBe("The end");
    expect(noteName(". . .")).toBe("Untitled");
  });
});

describe("the entry a note belongs to", () => {
  it("is written into the note's properties and read back", () => {
    const note = noteContent(null, exported("Twice a day"), "e1");
    expect(note).toContain('wallaby-id: "e1"\n---');
    expect(noteEntryId(note)).toBe("e1");
    const kept = noteContent("---\nstatus: reading\n---\nMine\n", "No properties\n", "e2");
    expect(kept).toContain("status: reading\nwallaby-id: \"e2\"");
    expect(noteEntryId("---\nwallaby-id: e3\n---\n")).toBe("e3");
    expect(noteEntryId("No properties")).toBeNull();
  });
});
