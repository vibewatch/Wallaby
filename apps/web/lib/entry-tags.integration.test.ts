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

/** The route handlers authenticate whoever the test says is signed in. */
const signedIn = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/api-auth", () => ({
  authenticateApiRequest: async () => signedIn.userId,
  unauthorized: () => Response.json({ error: { code: "access_denied", message: "Authentication required" } }, { status: 401 }),
}));

const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let db: typeof import("@/lib/db").db;
let entryRoute: typeof import("@/app/api/entries/[id]/route");

beforeAll(async () => {
  directory = join(".test-runs", `entry-tags-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "entry-tags.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  entryRoute = await import("@/app/api/entries/[id]/route");
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function entryWithTags(labels: string[]) {
  const userId = (await db.user.create({ data: { username: `tags-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
  signedIn.userId = userId;
  const { connectTags } = await import("@/lib/entries");
  const entry = await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: "https://example.com/a", title: "A", content: "<p>A</p>", tags: { connectOrCreate: connectTags(userId, labels) } } });
  return { userId, entryId: entry.id };
}

async function patch(entryId: string, body: unknown) {
  const response = await entryRoute.PATCH(new Request(`https://read.example/api/entries/${entryId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: entryId }) });
  return { status: response.status, body: await response.json() as { tags?: string[]; error?: { code: string } } };
}

async function labelsOf(entryId: string) {
  const entry = await db.entry.findUniqueOrThrow({ where: { id: entryId }, include: { tags: true } });
  return entry.tags.map(({ label }) => label).sort();
}

describe("PATCH /api/entries/:id tag changes", () => {
  it("adds and removes tags without touching tags another device added meanwhile", async () => {
    const { entryId } = await entryWithTags(["essays", "later"]);
    // Another device adds "science" while the phone is offline.
    expect((await patch(entryId, { addTags: ["science"] })).status).toBe(200);
    // The phone, which only knew essays and later, removes "later" and adds "Long reads".
    const result = await patch(entryId, { addTags: ["Long reads"], removeTags: ["LATER"] });
    expect(result.status).toBe(200);
    expect(await labelsOf(entryId)).toEqual(["Long reads", "essays", "science"]);
  });

  it("reuses an existing tag by slug and ignores removing a tag the entry doesn't have", async () => {
    const { userId, entryId } = await entryWithTags(["essays"]);
    const other = await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: "https://example.com/b", title: "B", content: "", tags: { create: { userId, label: "Science", slug: "science" } } } });
    expect((await patch(entryId, { addTags: "science, essays", removeTags: ["nothing-here"] })).status).toBe(200);
    expect(await labelsOf(entryId)).toEqual(["Science", "essays"]);
    expect(await db.tag.count({ where: { userId } })).toBe(2);
    expect(await labelsOf(other.id)).toEqual(["Science"]);
  });

  it("lets removal win when the same tag is added and removed", async () => {
    const { entryId } = await entryWithTags(["essays"]);
    expect((await patch(entryId, { addTags: ["Essays", "new"], removeTags: ["essays"] })).status).toBe(200);
    expect(await labelsOf(entryId)).toEqual(["new"]);
  });

  it("still replaces the whole list with tags, and refuses tags with a delta", async () => {
    const { entryId } = await entryWithTags(["essays", "later"]);
    expect((await patch(entryId, { tags: ["only"] })).status).toBe(200);
    expect(await labelsOf(entryId)).toEqual(["only"]);
    const combined = await patch(entryId, { tags: ["a"], addTags: ["b"] });
    expect(combined.status).toBe(400);
    expect(combined.body.error?.code).toBe("invalid_request");
    expect((await patch(entryId, { removeTags: Array.from({ length: 51 }, (_, index) => `t${index}`) })).status).toBe(400);
    expect(await labelsOf(entryId)).toEqual(["only"]);
  });
});
