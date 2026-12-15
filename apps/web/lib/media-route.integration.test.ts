import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

const session = { userId: "" };
vi.mock("@/auth", () => ({ auth: async () => (session.userId ? { user: { id: session.userId } } : null) }));

const webRoot = new URL("..", import.meta.url).pathname;
const execute = promisify(execFile);
const originalEnv = { DATABASE_URL: process.env.DATABASE_URL, WALLABY_MEDIA_DIR: process.env.WALLABY_MEDIA_DIR, AUTH_SECRET: process.env.AUTH_SECRET };
let directory: string;
let dbModule: typeof import("./db");
let route: typeof import("@/app/media/[id]/route");
let mediaAccess: typeof import("./media-access");
let tokens: typeof import("./api-tokens");

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "wallaby-media-route-"));
  process.env.DATABASE_URL = `file:${join(directory, "media.db")}`;
  process.env.WALLABY_MEDIA_DIR = join(directory, "media");
  process.env.AUTH_SECRET = "a media route test secret, long enough";
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env } });
  dbModule = await import("./db");
  route = await import("@/app/media/[id]/route");
  mediaAccess = await import("./media-access");
  tokens = await import("./api-tokens");
}, 30_000);

afterAll(async () => {
  await dbModule?.db.$disconnect();
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function storedImage() {
  const { db } = dbModule;
  const user = await db.user.create({ data: { username: `media-${randomUUID().slice(0, 8)}` } });
  const entry = await db.entry.create({ data: { userId: user.id, url: "https://media.example/a", givenUrl: "https://media.example/a", urlHash: randomUUID(), title: "Pictured", content: "<p>x</p>" } });
  const id = randomUUID();
  const bytes = Buffer.from("not really a png");
  const relativePath = `${user.id}/${entry.id}/${id}.png`;
  await mkdir(join(process.env.WALLABY_MEDIA_DIR!, user.id, entry.id), { recursive: true });
  await writeFile(join(process.env.WALLABY_MEDIA_DIR!, relativePath), bytes);
  await db.entryImage.create({ data: { id, userId: user.id, entryId: entry.id, originalUrl: "https://media.example/a.png", contentType: "image/png", byteSize: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), relativePath } });
  return { user, entry, id };
}

const get = (path: string, headers: HeadersInit = {}) => {
  const id = /\/media\/([^?]+)/.exec(path)![1];
  return route.GET(new Request(`https://wallaby.example${path}`, { headers }), { params: Promise.resolve({ id }) });
};

describe("/media/[id]", () => {
  it("is not found for someone who is neither its owner nor holding a signed link", async () => {
    const { id } = await storedImage();
    session.userId = "";
    const anonymous = await get(`/media/${id}`);
    expect(anonymous.status).toBe(404);
    expect(anonymous.headers.get("cache-control")).toBe("no-store");
    session.userId = (await dbModule.db.user.create({ data: { username: `other-${randomUUID().slice(0, 8)}` } })).id;
    expect((await get(`/media/${id}`)).status).toBe(404);
    expect((await get(`/media/${id}?access=${mediaAccess.mediaAccessToken(randomUUID(), session.userId)}`)).status).toBe(404);
  });

  it("is served privately to its owner, by session or API token", async () => {
    const { user, id } = await storedImage();
    session.userId = user.id;
    const bySession = await get(`/media/${id}`);
    expect(bySession.status).toBe(200);
    expect(bySession.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(await bySession.text()).toBe("not really a png");
    session.userId = "";
    const token = await tokens.issueApiToken(user.id, "Phone", { scope: "read" });
    expect((await get(`/media/${id}`, { authorization: `Bearer ${token}` })).status).toBe(200);
  });

  it("is served with a signed link, as the API's entries carry", async () => {
    const { user, id } = await storedImage();
    session.userId = "";
    const signed = mediaAccess.withMediaAccess(`/media/${id}`, user.id);
    const response = await get(signed);
    expect(response.status).toBe(200);
    // A link signed for someone else's content (a path pasted into their article) opens nothing.
    expect((await get(mediaAccess.withMediaAccess(`/media/${id}`, randomUUID()))).status).toBe(404);
    expect(response.headers.get("cache-control")).toContain("private");
  });

  it("is served to anyone while its entry is shared, and not after", async () => {
    const { entry, id } = await storedImage();
    session.userId = "";
    await dbModule.db.entry.update({ where: { id: entry.id }, data: { shareToken: randomUUID() } });
    const shared = await get(`/media/${id}`);
    expect(shared.status).toBe(200);
    expect(shared.headers.get("cache-control")).toBe("public, max-age=3600");
    await dbModule.db.entry.update({ where: { id: entry.id }, data: { shareToken: null } });
    expect((await get(`/media/${id}`)).status).toBe(404);
  });
});
