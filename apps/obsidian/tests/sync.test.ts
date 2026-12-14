import { describe, expect, it } from "vitest";

import { syncHighlights, type ChangePage, type NoteStore, type WallabyClient } from "../src/sync";

/** An instance whose highlights the test changes between syncs. */
function instance() {
  const articles = new Map<string, { title: string; quotes: string[] }>();
  let log: { at: number; entryId: string; title: string; quote: string; deleted?: boolean }[] = [];
  let clock = 0;
  const requests: (string | null)[] = [];
  const client: WallabyClient = {
    // Like the server: at most two highlights a page; deletions (only with `since`) up to the page's end.
    async changes(since) {
      requests.push(since);
      const after = log.filter(({ at }) => since === null || at > Number(since));
      const edits = after.filter(({ deleted }) => !deleted);
      const page = edits.slice(0, 2);
      const more = edits.length > 2;
      const deletions = since === null ? [] : after.filter(({ deleted, at }) => deleted && (!more || at <= page.at(-1)!.at));
      const last = Math.max(Number(since ?? 0), ...page.map(({ at }) => at), ...deletions.map(({ at }) => at));
      return {
        items: page.map(({ entryId, title }) => ({ entryId, entry: { id: entryId, title } })),
        deleted: deletions.map(({ entryId }) => ({ entryId })),
        next: String(last),
      } satisfies ChangePage;
    },
    async markdown(entryId) {
      const article = articles.get(entryId);
      return article ? `---\ntitle: "${article.title}"\n---\n\n${article.quotes.map((quote) => `> ${quote}`).join("\n\n")}\n` : null;
    },
  };
  return {
    client, requests,
    highlight(entryId: string, title: string, quote: string) {
      const article = articles.get(entryId) ?? { title, quotes: [] };
      article.quotes.push(quote);
      articles.set(entryId, article);
      log.push({ at: ++clock, entryId, title, quote });
    },
    unhighlight(entryId: string, quote: string) {
      const article = articles.get(entryId)!;
      article.quotes = article.quotes.filter((item) => item !== quote);
      // A deleted highlight is no longer among the changes, only among the deletions.
      log = log.filter((change) => change.deleted || change.entryId !== entryId || change.quote !== quote);
      log.push({ at: ++clock, entryId, title: article.title, quote, deleted: true });
    },
    deleteArticle(entryId: string) {
      articles.delete(entryId);
    },
  };
}

function vault(files: Record<string, string> = {}): NoteStore & { files: Record<string, string> } {
  return {
    files,
    async read(path) { return files[path] ?? null; },
    async write(path, content) { files[path] = content; },
  };
}

describe("syncing highlights", () => {
  it("writes a note for every article with highlights on the first sync, paging to the end", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    server.highlight("e2", "Bees", "They dance");
    server.highlight("e3", "Moon: a story", "It drifts");
    const notes = vault({ "Wallaby/Tides.md": "Someone else's note" });
    const result = await syncHighlights(server.client, notes, "Wallaby", { cursor: null, notes: {} });
    expect(result.state.notes).toEqual({ e1: "Wallaby/Tides 2.md", e2: "Wallaby/Bees.md", e3: "Wallaby/Moon a story.md" });
    expect(notes.files["Wallaby/Tides.md"]).toBe("Someone else's note");
    expect(notes.files["Wallaby/Tides 2.md"]).toContain("> Twice a day");
    expect(result.written).toHaveLength(3);
    expect(result.state.cursor).toBe("3");
    expect(server.requests).toEqual([null, "2", "3"]);
  });

  it("updates a note after highlights are added or deleted, keeping the reader's writing", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    const notes = vault();
    let { state } = await syncHighlights(server.client, notes, "Wallaby", { cursor: null, notes: {} });
    notes.files["Wallaby/Tides.md"] += "\nMy own thoughts.\n";

    server.highlight("e1", "Tides", "A spring tide");
    ({ state } = await syncHighlights(server.client, notes, "Wallaby", state));
    expect(notes.files["Wallaby/Tides.md"]).toContain("> Twice a day\n\n> A spring tide\n%% wallaby:end %%\n\nMy own thoughts.\n");

    server.unhighlight("e1", "Twice a day");
    const result = await syncHighlights(server.client, notes, "Wallaby", state);
    expect(result.written).toEqual(["Wallaby/Tides.md"]);
    expect(notes.files["Wallaby/Tides.md"]).not.toContain("Twice a day");
    expect(notes.files["Wallaby/Tides.md"]).toContain("My own thoughts.");
    expect(result.state.cursor).toBe("3");

    const quiet = await syncHighlights(server.client, notes, "Wallaby", result.state);
    expect(quiet.written).toEqual([]);
    expect(quiet.state.cursor).toBe("3");
  });

  it("leaves the note of a deleted article, and skips deletions in articles without a note", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    const notes = vault();
    const { state } = await syncHighlights(server.client, notes, "Wallaby", { cursor: null, notes: {} });
    const before = notes.files["Wallaby/Tides.md"];
    server.highlight("e1", "Tides", "Another");
    server.deleteArticle("e1");
    server.highlight("e2", "Bees", "They dance");
    server.unhighlight("e2", "They dance");
    const result = await syncHighlights(server.client, notes, "Wallaby", { ...state, notes: { e1: "Wallaby/Tides.md" } });
    expect(notes.files["Wallaby/Tides.md"]).toBe(before);
    expect(result.state.notes).toEqual({ e1: "Wallaby/Tides.md" });
    expect(result.written).toEqual([]);
    expect(result.state.cursor).toBe("4");
  });

  it("keeps the cursor when a note can't be written, so the next sync tries again", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    const broken: NoteStore = { async read() { return null; }, async write() { throw new Error("disk full"); } };
    const state = { cursor: null, notes: {} };
    await expect(syncHighlights(server.client, broken, "Wallaby", state)).rejects.toThrow("disk full");
    expect(state).toEqual({ cursor: null, notes: {} });
  });
});
