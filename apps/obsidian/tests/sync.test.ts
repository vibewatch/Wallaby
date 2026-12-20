import { describe, expect, it } from "vitest";

import { noteEntryId } from "../src/notes";
import { forInstance, syncHighlights, type ChangePage, type NoteStore, type SyncState, type WallabyClient } from "../src/sync";

const fresh = (): SyncState => ({ instance: "https://read.example", cursor: null, notes: {}, retry: {} });

/** An instance whose highlights the test changes between syncs. */
function instance() {
  const articles = new Map<string, { title: string; quotes: string[] }>();
  let log: { at: number; entryId: string; title: string; quote: string; deleted?: boolean }[] = [];
  let clock = 0;
  const requests: (string | null)[] = [];
  const failing = new Set<string>();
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
      if (failing.has(entryId)) throw new Error(`HTTP 500 for ${entryId}`);
      const article = articles.get(entryId);
      return article ? `---\ntitle: "${article.title}"\n---\n\n${article.quotes.map((quote) => `> ${quote}`).join("\n\n")}\n` : null;
    },
  };
  return {
    client, requests, failing,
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
    async byEntry() {
      return new Map(Object.entries(files).flatMap(([path, text]) => { const id = noteEntryId(text); return id ? [[id, path] as const] : []; }));
    },
  };
}

describe("syncing highlights", () => {
  it("writes a note for every article with highlights on the first sync, paging to the end", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    server.highlight("e2", "Bees", "They dance");
    server.highlight("e3", "Moon: a story", "It drifts");
    const notes = vault({ "Wallaby/Tides.md": "Someone else's note" });
    const result = await syncHighlights(server.client, notes, "Wallaby", fresh());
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
    let { state } = await syncHighlights(server.client, notes, "Wallaby", fresh());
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
    const { state } = await syncHighlights(server.client, notes, "Wallaby", fresh());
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

  it("keeps the state when the changes can't be read", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    const state = fresh();
    const offline = { ...server.client, async changes() { throw new Error("offline"); } };
    await expect(syncHighlights(offline, vault(), "Wallaby", state)).rejects.toThrow("offline");
    expect(state).toEqual(fresh());
  });

  it("writes the other notes when one article fails, reports it, and retries it at the next sync", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    server.highlight("e2", "Bees", "They dance");
    server.highlight("e3", "Moon", "It drifts");
    server.failing.add("e2");
    const notes = vault();
    const first = await syncHighlights(server.client, notes, "Wallaby", fresh());
    expect(first.written).toEqual(["Wallaby/Tides.md", "Wallaby/Moon.md"]);
    expect(first.failed).toEqual([{ entryId: "e2", title: "Bees", message: "HTTP 500 for e2" }]);
    expect(first.state).toMatchObject({ cursor: "3", retry: { e2: "Bees" } });

    // Still failing: still remembered, nothing else is rewritten.
    const again = await syncHighlights(server.client, notes, "Wallaby", first.state);
    expect(again.failed).toHaveLength(1);
    expect(again.state.retry).toEqual({ e2: "Bees" });

    server.failing.clear();
    const retried = await syncHighlights(server.client, notes, "Wallaby", again.state);
    expect(retried.written).toEqual(["Wallaby/Bees.md"]);
    expect(retried.failed).toEqual([]);
    expect(retried.state.retry).toEqual({});
  });

  it("forgets a failed article once it is deleted", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    server.failing.add("e1");
    const { state } = await syncHighlights(server.client, vault(), "Wallaby", fresh());
    server.failing.clear();
    server.deleteArticle("e1");
    expect((await syncHighlights(server.client, vault(), "Wallaby", state)).state.retry).toEqual({});
  });

  it("reports a note that can't be written without mapping the article to it", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    const broken: NoteStore = { ...vault(), async write() { throw new Error("disk full"); } };
    const result = await syncHighlights(server.client, broken, "Wallaby", fresh());
    expect(result.failed).toEqual([{ entryId: "e1", title: "Tides", message: "disk full" }]);
    expect(result.state.notes).toEqual({});
    expect(result.state.retry).toEqual({ e1: "Tides" });
  });

  it("hands over each note's place as soon as it is written", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    server.highlight("e2", "Bees", "They dance");
    const remembered: SyncState[] = [];
    await syncHighlights(server.client, vault(), "Wallaby", fresh(), async (state) => { remembered.push(state); });
    expect(remembered.map(({ notes }) => notes)).toEqual([{ e1: "Wallaby/Tides.md" }, { e1: "Wallaby/Tides.md", e2: "Wallaby/Bees.md" }]);
    expect(remembered.every(({ cursor }) => cursor === null)).toBe(true);
  });

  it("finds an article's note by its id instead of writing a second one when the state was lost", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    const notes = vault();
    await syncHighlights(server.client, notes, "Wallaby", fresh());
    notes.files["Wallaby/Moved/My tides.md"] = notes.files["Wallaby/Tides.md"]! + "Mine\n";
    delete notes.files["Wallaby/Tides.md"];
    server.highlight("e1", "Tides", "A spring tide");
    const result = await syncHighlights(server.client, notes, "Wallaby", fresh());
    expect(Object.keys(notes.files)).toEqual(["Wallaby/Moved/My tides.md"]);
    expect(result.state.notes).toEqual({ e1: "Wallaby/Moved/My tides.md" });
    expect(notes.files["Wallaby/Moved/My tides.md"]).toContain("> A spring tide");
    expect(notes.files["Wallaby/Moved/My tides.md"]).toContain("Mine");
  });

  it("recovers and remembers a mapped note after its containing folder is renamed", async () => {
    const server = instance();
    server.highlight("e1", "Tides", "Twice a day");
    const notes = vault();
    const { state } = await syncHighlights(server.client, notes, "Wallaby", fresh());
    notes.files["Renamed/Tides.md"] = notes.files["Wallaby/Tides.md"]! + "\nMy thoughts.\n";
    delete notes.files["Wallaby/Tides.md"];
    server.highlight("e1", "Tides", "A spring tide");
    const remembered: SyncState[] = [];
    const result = await syncHighlights(server.client, notes, "Wallaby", state, async (value) => { remembered.push(value); });
    expect(Object.keys(notes.files)).toEqual(["Renamed/Tides.md"]);
    expect(notes.files["Renamed/Tides.md"]).toContain("A spring tide");
    expect(notes.files["Renamed/Tides.md"]).toContain("My thoughts.");
    expect(result.state.notes).toEqual({ e1: "Renamed/Tides.md" });
    expect(remembered[0]?.notes).toEqual(result.state.notes);
  });
});

describe("the instance the state belongs to", () => {
  const synced: SyncState = { instance: "https://read.example", cursor: "7", notes: { e1: "Wallaby/Tides.md" }, retry: { e2: "Bees" } };

  it("is kept for the instance it was synced with", () => {
    expect(forInstance(synced, "https://read.example")).toBe(synced);
  });

  it("starts over, adopting notes by id, for another instance", () => {
    expect(forInstance(synced, "https://other.example")).toEqual({ instance: "https://other.example", cursor: null, notes: {}, retry: {} });
  });

  it("is claimed by the first instance synced", () => {
    expect(forInstance({ ...synced, instance: null }, "https://read.example")).toEqual(synced);
  });
});
