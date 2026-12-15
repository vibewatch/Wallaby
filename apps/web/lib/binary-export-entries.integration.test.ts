import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

const session = { userId: "" };
vi.mock("@/auth", () => ({ auth: async () => (session.userId ? { user: { id: session.userId } } : null) }));

const webRoot = new URL("..", import.meta.url).pathname;
const execute = promisify(execFile);
const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let dbModule: typeof import("./db");
let selection: typeof import("./binary-export-entries");

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "wallaby-binary-export-"));
  process.env.DATABASE_URL = `file:${join(directory, "export.db")}`;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env } });
  dbModule = await import("./db");
  selection = await import("./binary-export-entries");
}, 30_000);

afterAll(async () => {
  await dbModule?.db.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function libraryOf(count: number, content = "<p>A short article.</p>") {
  const user = await dbModule.db.user.create({ data: { username: `exporter-${count}-${Date.now()}` } });
  await dbModule.db.entry.createMany({ data: Array.from({ length: count }, (_, index) => ({
    userId: user.id, url: `https://export.example/${index}`, givenUrl: `https://export.example/${index}`, urlHash: `${user.id}-${index}`,
    title: `Article ${String(index).padStart(4, "0")}`, content,
  })) });
  return user;
}

describe("EPUB and PDF export selection", () => {
  const limits = { entries: 3, bytes: 1_000 };

  it("loads every selected entry, in order, within the limits", async () => {
    const user = await libraryOf(3);
    const result = await selection.loadBinaryExportEntries({ userId: user.id }, { title: "desc" }, "pdf", limits);
    expect(result.ok && result.entries.map(({ title }) => title)).toEqual(["Article 0002", "Article 0001", "Article 0000"]);
  });

  it("refuses more entries than the limit", async () => {
    const user = await libraryOf(4);
    expect(await selection.loadBinaryExportEntries({ userId: user.id }, { title: "asc" }, "epub", limits)).toMatchObject({ ok: false, limit: "entries" });
  });

  it("refuses more content than the limit", async () => {
    const user = await libraryOf(3, `<p>${"x".repeat(400)}</p>`);
    expect(await selection.loadBinaryExportEntries({ userId: user.id }, { title: "asc" }, "epub", limits)).toMatchObject({ ok: false, limit: "bytes" });
  });

  it("answers 413 from the export route with a way forward, and the text formats still stream", async () => {
    const user = await libraryOf(selection.binaryExportLimits.entries + 1);
    session.userId = user.id;
    const { GET } = await import("@/app/export/[format]/route");
    const context = (format: string) => ({ params: Promise.resolve({ format }) });
    const epub = await GET(new Request("https://wallaby.example/export/epub?scope=all"), context("epub"));
    expect(epub.status).toBe(413);
    expect(await epub.text()).toMatch(/at most 500 entries.*narrower selection.*JSON/);
    const json = await GET(new Request("https://wallaby.example/export/json?scope=all"), context("json"));
    expect(json.status).toBe(200);
    expect(await json.text()).toContain("Article 0500");
  }, 30_000);
});
