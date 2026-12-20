import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("..", import.meta.url).pathname;
const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000 });
vi.mock("@/lib/log", () => ({ log: vi.fn() }));
vi.mock("@/lib/tracing", () => ({ inSpan: async (_name: string, _attributes: unknown, work: (span: { setAttribute: () => void }) => Promise<unknown>) => work({ setAttribute: () => {} }) }));
vi.mock("@/lib/ai/azure-auth", () => ({ azureAccessToken: vi.fn() }));

/** The route handlers authenticate whoever the test says is signed in. */
const signedIn = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/api-auth", () => ({
  authenticateApiRequest: async () => signedIn.userId,
  unauthorized: () => Response.json({ error: { code: "access_denied", message: "Authentication required" } }, { status: 401 }),
}));

const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let db: typeof import("@/lib/db").db;
let entryAnnotations: typeof import("@/app/api/entries/[id]/annotations/route");
let annotationList: typeof import("@/app/api/annotations/route");
let annotationItem: typeof import("@/app/api/annotations/[id]/route");
let exportMarkdown: typeof import("@/app/api/entries/[id]/annotations/export.md/route");
let exportZip: typeof import("@/app/api/annotations/export.zip/route");
let entryRoute: typeof import("@/app/api/entries/[id]/route");
let paragraphsRoute: typeof import("@/app/api/entries/[id]/paragraphs/route");
let entriesRoute: typeof import("@/app/api/entries/route");
let booksRoute: typeof import("@/app/api/books/route");
let passagesRoute: typeof import("@/app/api/books/passages/route");

const article = [
  "<h2>On tides</h2>",
  "<p>The moon pulls the sea. Twice a day the water rises.</p>",
  "<p>Sailors say the moon pulls the sea, and they are right.</p>",
  "<p>A <em>spring</em>   tide\n follows the full moon.</p>",
].join("");

async function newUser() {
  return (await db.user.create({ data: { username: `notes-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
}

async function newEntry(userId: string, content = article) {
  return (await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: "https://example.com/tides", title: "Tides", content, domainName: "example.com", publishedBy: ["Ada"], tags: { create: { userId, label: `sea-${randomUUID().slice(0, 4)}`, slug: randomUUID() } } } })).id;
}

function post(entryId: string, body: unknown) {
  return entryAnnotations.POST(new Request(`https://read.example/api/entries/${entryId}/annotations`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: entryId }) });
}

async function since(value?: string) {
  const response = await annotationList.GET(new Request(`https://read.example/api/annotations${value ? `?since=${encodeURIComponent(value)}` : ""}`));
  return { status: response.status, body: await response.json() as { items: { id: string; text: string; entry: { id: string; title: string } }[]; deleted?: { id: string; entryId: string; deletedAt: string }[]; next: string } };
}

beforeAll(async () => {
  directory = join(".test-runs", `annotations-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "annotations.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  entryAnnotations = await import("@/app/api/entries/[id]/annotations/route");
  annotationList = await import("@/app/api/annotations/route");
  annotationItem = await import("@/app/api/annotations/[id]/route");
  exportMarkdown = await import("@/app/api/entries/[id]/annotations/export.md/route");
  exportZip = await import("@/app/api/annotations/export.zip/route");
  entryRoute = await import("@/app/api/entries/[id]/route");
  paragraphsRoute = await import("@/app/api/entries/[id]/paragraphs/route");
  entriesRoute = await import("@/app/api/entries/route");
  booksRoute = await import("@/app/api/books/route");
  passagesRoute = await import("@/app/api/books/passages/route");
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe("highlights from a quote", () => {
  it("resolves a quote to anchors in the speech paragraphs and to the web reader's ranges", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const response = await post(entryId, { quote: "Twice a day", color: "green" });
    expect(response.status).toBe(201);
    const annotation = await response.json();
    expect(annotation).toMatchObject({ quote: "Twice a day", text: "", color: "green", anchors: [{ paragraph: 1, start: 24, end: 35 }] });
    expect(annotation.ranges).toEqual([{ start: "1/0", startOffset: 24, end: "1/0", endOffset: 35 }]);
  });

  it("tells repeated quotes apart by the text before and after them", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    // "moon pulls the sea" is in paragraphs 1 and 2; without context the first one wins.
    const plain = await (await post(entryId, { quote: "moon pulls the sea" })).json();
    expect(plain.anchors).toEqual([{ paragraph: 1, start: 4, end: 22 }]);
    const byPrefix = await (await post(entryId, { quote: "moon pulls the sea", prefix: "Sailors say the " })).json();
    expect(byPrefix.anchors).toEqual([{ paragraph: 2, start: 16, end: 34 }]);
    const bySuffix = await (await post(entryId, { quote: "moon pulls the sea", suffix: ", and they are right." })).json();
    expect(bySuffix.anchors).toEqual([{ paragraph: 2, start: 16, end: 34 }]);
    // Context longer than 32 characters is compared only up to 32; whitespace in it does not matter.
    const longContext = await (await post(entryId, { quote: "moon pulls the sea", prefix: "x".repeat(200) + "On tides\nThe  ", suffix: ".  Twice a day the water rises." + "y".repeat(200) })).json();
    expect(longContext.anchors).toEqual([{ paragraph: 1, start: 4, end: 22 }]);
  });

  it("ignores whitespace differences, including line breaks between paragraphs", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const inside = await (await post(entryId, { quote: "A spring tide follows" })).json();
    expect(inside.anchors).toEqual([{ paragraph: 3, start: 0, end: 21 }]);
    const across = await (await post(entryId, { quote: "they are right.\n\nA  spring", text: "Two paragraphs" })).json();
    expect(across.anchors).toEqual([{ paragraph: 2, start: 40, end: 55 }, { paragraph: 3, start: 0, end: 8 }]);
    expect(across.ranges).toHaveLength(2);
  });

  it("rejects a quote that is not in the article", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const response = await post(entryId, { quote: "The sun pulls the sea" });
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("quote_not_found");
    expect(await db.annotation.count({ where: { entryId } })).toBe(0);
  });

  it("keeps the browser's ranges when the quote cannot be matched to a paragraph", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId, "<div>Loose text <span>outside</span> paragraphs</div><p>Inside.</p>");
    const ranges = [{ start: "0/0", startOffset: 0, end: "0/0", endOffset: 5 }];
    const annotation = await (await post(entryId, { quote: "Loose", text: "Note", ranges })).json();
    expect(annotation).toMatchObject({ ranges, anchors: [] });
  });

  it("validates input", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    expect((await post(entryId, {})).status).toBe(400);
    expect((await post(entryId, { quote: "moon", color: "red" })).status).toBe(400);
  });
});

describe("incremental sync", () => {
  it("reports entry-cascaded highlight deletions while keeping other entries and users", async () => {
    signedIn.userId = await newUser();
    const userId = signedIn.userId;
    const entryId = await newEntry(userId);
    const keptEntry = await newEntry(userId);
    const otherUser = await newUser();
    const otherEntry = await newEntry(otherUser);
    const doomed = await (await post(entryId, { quote: "Twice a day" })).json();
    const kept = await (await post(keptEntry, { quote: "Twice a day" })).json();
    const cursor = (await since()).body.next;
    const { deleteEntriesWithMedia } = await import("@/lib/article-images");
    expect(await deleteEntriesWithMedia(userId, { id: { in: [entryId, otherEntry] } })).toBe(1);
    const after = await since(cursor);
    expect(after.body.deleted).toEqual([{ id: doomed.id, entryId, deletedAt: expect.any(String) }]);
    expect(await db.annotation.findUnique({ where: { id: kept.id } })).not.toBeNull();
    expect(await db.entry.findUnique({ where: { id: otherEntry } })).not.toBeNull();
    expect(await deleteEntriesWithMedia(userId, { id: entryId })).toBe(0);
    expect((await since(after.body.next)).body.deleted).toEqual([]);
  });

  it("rolls back entry deletion if its highlight tombstones cannot be written", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const annotation = await (await post(entryId, { quote: "Twice a day" })).json();
    const { deleteEntriesWithMedia } = await import("@/lib/article-images");
    await db.$executeRawUnsafe(`CREATE TRIGGER reject_entry_tombstone BEFORE INSERT ON "AnnotationDeletion" BEGIN SELECT RAISE(ABORT, 'tombstone unavailable'); END`);
    try {
      await expect(deleteEntriesWithMedia(signedIn.userId, { id: entryId })).rejects.toThrow();
      expect(await db.entry.findUnique({ where: { id: entryId } })).not.toBeNull();
      expect(await db.annotation.findUnique({ where: { id: annotation.id } })).not.toBeNull();
    } finally {
      await db.$executeRawUnsafe("DROP TRIGGER reject_entry_tombstone");
    }
  });
  it("returns only highlights created or edited after `since`", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const first = await (await post(entryId, { quote: "Twice a day", text: "One" })).json();
    const everything = await since();
    expect(everything.status).toBe(200);
    expect(everything.body.items.map(({ id }) => id)).toEqual([first.id]);
    expect(everything.body.items[0]!.entry).toMatchObject({ id: entryId, title: "Tides" });
    expect(everything.body.next).toBe(first.updatedAt);

    expect((await since(everything.body.next)).body).toEqual({ items: [], deleted: [], next: everything.body.next });

    await new Promise((settle) => setTimeout(settle, 5));
    const second = await (await post(entryId, { quote: "A spring tide", text: "Two" })).json();
    await new Promise((settle) => setTimeout(settle, 5));
    const edit = await annotationItem.PATCH(new Request(`https://read.example/api/annotations/${first.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "One, edited" }) }), { params: Promise.resolve({ id: first.id }) });
    expect(edit.status).toBe(200);
    const changed = await since(everything.body.next);
    expect(changed.body.items.map(({ id, text }) => [id, text])).toEqual([[second.id, "Two"], [first.id, "One, edited"]]);
    expect(new Date(changed.body.next).getTime()).toBeGreaterThan(new Date(everything.body.next).getTime());
  });

  it("reports deleted highlights after `since`, and not a review as an edit", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const kept = await (await post(entryId, { quote: "Twice a day" })).json();
    const doomed = await (await post(entryId, { quote: "A spring tide" })).json();
    const start = (await since()).body.next;
    expect((await since()).body.deleted).toEqual([]);

    await new Promise((settle) => setTimeout(settle, 5));
    const { recordReview } = await import("@/lib/review");
    await recordReview(signedIn.userId, kept.id, "remembered");
    expect((await since(start)).body.items).toEqual([]);

    const removed = await annotationItem.DELETE(new Request(`https://read.example/api/annotations/${doomed.id}`, { method: "DELETE" }), { params: Promise.resolve({ id: doomed.id }) });
    expect(removed.status).toBe(204);
    const after = await since(start);
    expect(after.body.items).toEqual([]);
    expect(after.body.deleted).toEqual([{ id: doomed.id, entryId, deletedAt: expect.any(String) }]);
    expect(after.body.next).toBe(after.body.deleted![0]!.deletedAt);
    expect((await since(after.body.next)).body.deleted).toEqual([]);
  });

  it("keeps deletions within a page's end when there is more to come, and forgets old ones", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const sync = await import("@/lib/annotation-sync");
    const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
    for (const [index, seconds] of [2, 4].entries()) {
      await db.annotation.create({ data: { userId, entryId, text: `n${index}`, quote: "", ranges: [], createdAt: at(seconds), updatedAt: at(seconds) } });
    }
    const gone = await db.annotation.create({ data: { userId, entryId, text: "gone", quote: "", ranges: [], createdAt: at(1), updatedAt: at(1) } });
    expect(await sync.deleteAnnotations(userId, { id: gone.id }, at(3))).toBe(1);
    const page = await sync.annotationsChangedSince(userId, at(0), 1);
    expect([page.items.map(({ text }) => text), page.deleted, page.next]).toEqual([["n0"], [], at(2).toISOString()]);
    const rest = await sync.annotationsChangedSince(userId, new Date(page.next), 1);
    expect([rest.items.map(({ text }) => text), rest.deleted.map(({ id }) => id), rest.next]).toEqual([["n1"], [gone.id], at(4).toISOString()]);

    const later = await db.annotation.create({ data: { userId, entryId, text: "later", quote: "", ranges: [] } });
    await sync.deleteAnnotations(userId, { id: later.id }, new Date(at(3).getTime() + 91 * 86_400_000));
    expect(await db.annotationDeletion.findMany({ where: { userId }, select: { id: true } })).toEqual([{ id: later.id }]);
  });

  it("does not return another user's highlights and rejects a bad date", async () => {
    const owner = await newUser();
    signedIn.userId = owner;
    await post(await newEntry(owner), { quote: "Twice a day" });
    signedIn.userId = await newUser();
    expect((await since()).body.items).toEqual([]);
    expect((await since("yesterday-ish")).status).toBe(400);
  });

  it("pages without splitting highlights that changed at the same instant", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const sync = await import("@/lib/annotation-sync");
    const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
    for (const [index, seconds] of [1, 2, 2, 3].entries()) {
      await db.annotation.create({ data: { userId, entryId, text: `n${index}`, quote: "", ranges: [], createdAt: at(seconds), updatedAt: at(seconds) } });
    }
    const page = await sync.annotationsChangedSince(userId, null, 2);
    expect(page.items.map(({ text }) => text)).toEqual(["n0"]);
    const rest = await sync.annotationsChangedSince(userId, new Date(page.next), 2);
    expect(rest.items.map(({ text }) => text)).toEqual(["n1", "n2"]);
    const crowded = await sync.annotationsChangedSince(userId, new Date(page.next), 1);
    expect(crowded.items.map(({ text }) => text)).toEqual(["n1", "n2"]);
    expect((await sync.annotationsChangedSince(userId, new Date(rest.next), 2)).items.map(({ text }) => text)).toEqual(["n3"]);
  });
});

describe("Markdown export", () => {
  it("exports one article with the user's template, and every article as a ZIP", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const highlight = await (await post(entryId, { quote: "Twice a day", text: "Tides are *regular*" })).json();
    await newEntry(signedIn.userId); // No highlights: not exported.
    const response = await exportMarkdown.GET(new Request(`https://read.example/api/entries/${entryId}/annotations/export.md`), { params: Promise.resolve({ id: entryId }) });
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("content-disposition")).toContain("Tides.md");
    const markdown = await response.text();
    expect(markdown).toMatch(/^---\ntitle: "Tides"\nurl: "https:\/\/example\.com\/[^"]+"\nauthor: "Ada"\ntags: \["sea-/);
    expect(markdown).toContain(`> Twice a day\n\nTides are \\*regular\\*\n\n[Open in Wallaby](https://read.example/entries/${entryId}#annotation-${highlight.id})`);

    await db.userPreference.update({ where: { userId: signedIn.userId }, data: { annotationTemplate: "{{#highlights}}- {{quote}} ({{title}})\n{{/highlights}}" } });
    const archive = await exportZip.GET(new Request("https://read.example/api/annotations/export.zip"));
    expect(archive.headers.get("content-type")).toBe("application/zip");
    const { unzipSync, strFromU8 } = await import("fflate");
    const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
    expect(Object.keys(files)).toEqual(["Tides.md"]);
    expect(strFromU8(files["Tides.md"]!)).toBe("- Twice a day (Tides)\n");
  });
});

describe("app readers without JavaScript", () => {
  it("lists the readable paragraphs anchors index into", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const response = await paragraphsRoute.GET(new Request(`https://read.example/api/entries/${entryId}/paragraphs`), { params: Promise.resolve({ id: entryId }) });
    expect(await response.json()).toEqual({ paragraphs: ["On tides", "The moon pulls the sea. Twice a day the water rises.", "Sailors say the moon pulls the sea, and they are right.", "A spring tide follows the full moon."] });
    const missing = await paragraphsRoute.GET(new Request("https://read.example/api/entries/nope/paragraphs"), { params: Promise.resolve({ id: "nope" }) });
    expect(missing.status).toBe(404);
  });

  it("serves content with highlights marked and paragraphs numbered, split at element boundaries", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const across = await (await post(entryId, { quote: "they are right. A spring tide", color: "blue" })).json();
    const inside = await (await post(entryId, { quote: "Twice a day" })).json();
    const get = async (query: string) => (await (await entryRoute.GET(new Request(`https://read.example/api/entries/${entryId}?${query}`), { params: Promise.resolve({ id: entryId }) })).json()).content as string;

    expect(await get("include=content")).toBe(article);
    const html = await get("include=content&highlights=1");
    expect(html).toBe([
      "<h2 data-paragraph=\"0\">On tides</h2>",
      `<p data-paragraph="1">The moon pulls the sea. <mark class="wallaby-highlight" data-annotation-id="${inside.id}" data-color="yellow">Twice a day</mark> the water rises.</p>`,
      `<p data-paragraph="2">Sailors say the moon pulls the sea, and <mark class="wallaby-highlight" data-annotation-id="${across.id}" data-color="blue">they are right.</mark></p>`,
      `<p data-paragraph="3"><mark class="wallaby-highlight" data-annotation-id="${across.id}" data-color="blue">A </mark><em><mark class="wallaby-highlight" data-annotation-id="${across.id}" data-color="blue">spring</mark></em><mark class="wallaby-highlight" data-annotation-id="${across.id}" data-color="blue">   tide</mark>\n follows the full moon.</p>`,
    ].join(""));

    // The article sanitizer keeps every mark and paragraph number.
    const { getExtractor } = await import("@/lib/extractor");
    const cleaned = getExtractor().cleanupHtml(html, "https://example.com/tides");
    expect(cleaned.match(/<mark class="wallaby-highlight" data-annotation-id="[^"]+" data-color="[a-z]+">/g)).toHaveLength(5);
    expect(cleaned.match(/data-paragraph="\d"/g)).toHaveLength(4);
  });

  it("loads many articles in one request, in the order asked, with highlights marked like a single one", async () => {
    signedIn.userId = await newUser();
    const first = await newEntry(signedIn.userId);
    const second = await newEntry(signedIn.userId, "<p>Second article.</p>");
    await post(first, { quote: "Twice a day" });
    const strangers = await newEntry(await newUser());
    const single = (await (await entryRoute.GET(new Request(`https://read.example/api/entries/${first}?include=content&highlights=1`), { params: Promise.resolve({ id: first }) })).json()).content as string;

    const list = async (query: string) => entriesRoute.GET(new Request(`https://read.example/api/entries?${query}`));
    const response = await list(`ids=${second},nope,${strangers},${first},${second}&include=content&highlights=1`);
    const body = await response.json() as { items: { id: string; content: string }[]; total: number };
    expect(body.items.map((item) => item.id)).toEqual([second, first]);
    expect(body.total).toBe(2);
    expect(body.items[1].content).toBe(single);
    expect(body.items[0].content).toBe("<p data-paragraph=\"0\">Second article.</p>");

    const plain = await (await list(`ids=${first}&include=content`)).json() as { items: { content: string }[] };
    expect(plain.items[0].content).toBe(article);
    const summaries = await (await list(`ids=${first}`)).json() as { items: Record<string, unknown>[] };
    expect(summaries.items[0]).not.toHaveProperty("content");
    expect((await list(`ids=${Array.from({ length: 101 }, (_, i) => `e${i}`).join(",")}`)).status).toBe(400);
    // With their content, entries are parsed on the server, so fewer come at once.
    expect((await list(`ids=${Array.from({ length: 21 }, (_, i) => `e${i}`).join(",")}&include=content`)).status).toBe(400);
    expect((await list(`ids=${Array.from({ length: 21 }, (_, i) => `e${i}`).join(",")}`)).status).toBe(200);
  });

  it("sends an app keeping articles offline their paragraphs and highlights, and leaves out text it already has", async () => {
    signedIn.userId = await newUser();
    const first = await newEntry(signedIn.userId);
    const second = await newEntry(signedIn.userId, "<p>Second article.</p>");
    await post(first, { quote: "Twice a day" });
    type Copy = { id: string; content?: string; contentVersion: string; paragraphs?: string[]; annotations?: { quote: string }[] };
    const list = async (query: string) => (await (await entriesRoute.GET(new Request(`https://read.example/api/entries?${query}`))).json() as { items: Copy[] }).items;

    const [one, two] = await list(`ids=${first},${second}&include=content,paragraphs,annotations&highlights=1`);
    const paragraphs = (await (await paragraphsRoute.GET(new Request(`https://read.example/api/entries/${first}/paragraphs`), { params: Promise.resolve({ id: first }) })).json()).paragraphs;
    expect(one.paragraphs).toEqual(paragraphs);
    expect(one.annotations?.map((annotation) => annotation.quote)).toEqual(["Twice a day"]);
    expect(two).toMatchObject({ content: "<p data-paragraph=\"0\">Second article.</p>", paragraphs: ["Second article."], annotations: [] });
    const single = await (await entryRoute.GET(new Request(`https://read.example/api/entries/${first}?include=content&highlights=1`), { params: Promise.resolve({ id: first }) })).json();
    expect(single.contentVersion).toBe(one.contentVersion);

    // Already kept: only what may have changed comes back, notes included.
    const [same, changed] = await list(`ids=${first},${second}&include=content,paragraphs,annotations&highlights=1&known=${first}:${one.contentVersion},${second}:stale`);
    expect(same).not.toHaveProperty("content");
    expect(same).not.toHaveProperty("paragraphs");
    expect(same).toMatchObject({ contentVersion: one.contentVersion, annotations: [{ quote: "Twice a day" }] });
    expect(changed).toMatchObject({ content: two.content, paragraphs: ["Second article."] });

    // A new highlight marks the text again, so its version changes.
    await post(first, { quote: "Sailors say" });
    const [marked] = await list(`ids=${first}&include=content&highlights=1&known=${first}:${one.contentVersion}`);
    expect(marked.contentVersion).not.toBe(one.contentVersion);
    expect(marked.content).toContain("wallaby-highlight");
  });
});

describe("passages from paper books", () => {
  function addPassage(body: unknown) {
    return passagesRoute.POST(new Request("https://read.example/api/books/passages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  }
  type Added = { book: { id: string; title: string; author: string }; annotation: { id: string; quote: string; text: string; anchors: { paragraph: number }[] } };

  it("keeps each book as one entry, its passages as highlights with their page", async () => {
    signedIn.userId = await newUser();
    // As recognized from a photo: broken lines, a word hyphenated across them.
    const first = await addPassage({ title: "The Sea Around Us", author: "Rachel Carson", passage: "The sea has always chal-\nlenged the minds\nand imaginations of men.", page: 12, note: "Opening line" });
    expect(first.status).toBe(201);
    const one = await first.json() as Added;
    expect(one.annotation).toMatchObject({ quote: "The sea has always challenged the minds and imaginations of men.", text: "Opening line" });
    expect(one.annotation.anchors).toEqual([expect.objectContaining({ paragraph: 0 })]);

    // The same book, however its title is typed: the passage joins it.
    const second = await (await addPassage({ title: "the sea  around us", author: "RACHEL CARSON", passage: "Beneath the surface lies a world of darkness." })).json() as Added;
    expect(second.book.id).toBe(one.book.id);
    expect(second.annotation.anchors).toEqual([expect.objectContaining({ paragraph: 1 })]);

    // Scanned twice: nothing is added, and the existing highlight comes back.
    const again = await addPassage({ title: "The Sea Around Us", author: "Rachel Carson", passage: "The sea has always challenged the minds and imaginations of men." });
    expect(again.status).toBe(200);
    expect((await again.json() as Added).annotation.id).toBe(one.annotation.id);

    const entry = await db.entry.findUniqueOrThrow({ where: { id: one.book.id }, select: { content: true, domainName: true, publishedBy: true, annotations: true } });
    expect(entry.content).toBe('<p data-page="12">The sea has always challenged the minds and imaginations of men.</p><p>Beneath the surface lies a world of darkness.</p>');
    expect(entry).toMatchObject({ domainName: "book", publishedBy: ["Rachel Carson"] });
    expect(entry.annotations).toHaveLength(2);

    // A refetch keeps the passages: there is no page to fetch.
    const { reloadEntry, SavedCopyKeptError } = await import("@/lib/entries");
    await expect(reloadEntry(signedIn.userId, one.book.id)).rejects.toBeInstanceOf(SavedCopyKeptError);

    const books = await (await booksRoute.GET(new Request("https://read.example/api/books"))).json() as { items: { id: string; title: string; author: string; passages: number }[] };
    expect(books.items).toEqual([expect.objectContaining({ id: one.book.id, title: "The Sea Around Us", author: "Rachel Carson", passages: 2 })]);
  });

  it("validates passages", async () => {
    signedIn.userId = await newUser();
    expect((await addPassage({ title: "", passage: "Words" })).status).toBe(400);
    expect((await addPassage({ title: "A book", passage: "  \n " })).status).toBe(400);
    expect((await addPassage({ title: "A book", passage: "Words", page: 0 })).status).toBe(400);
  });
});

describe("continue reading", () => {
  it("lists unread articles started and not finished, the most recently read first", async () => {
    signedIn.userId = await newUser();
    const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 9, minutes));
    const make = async (title: string, readingProgress: number, minutes: number, archived = false) => {
      const id = await newEntry(signedIn.userId!);
      await db.entry.update({ where: { id }, data: { title, readingProgress, readingProgressAt: at(minutes), archived } });
      return id;
    };
    const earlier = await make("Half read", 0.5, 1);
    const latest = await make("Just started", 0.1, 5);
    await make("Finished", 0.97, 9);
    await make("Barely opened", 0.01, 8);
    await make("Archived halfway", 0.4, 7, true);
    const response = await entriesRoute.GET(new Request("https://read.example/api/entries?view=reading"));
    const body = await response.json() as { items: { id: string }[]; total: number };
    expect(body.items.map((item) => item.id)).toEqual([latest, earlier]);
    expect(body.total).toBe(2);
  });
});
