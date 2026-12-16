import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import sharp from "sharp";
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

async function storedImage(bytes = Buffer.from("not really a png")) {
  const { db } = dbModule;
  const user = await db.user.create({ data: { username: `media-${randomUUID().slice(0, 8)}` } });
  const entry = await db.entry.create({ data: { userId: user.id, url: "https://media.example/a", givenUrl: "https://media.example/a", urlHash: randomUUID(), title: "Pictured", content: "<p>x</p>" } });
  const id = randomUUID();
  const relativePath = `${user.id}/${entry.id}/${id}.png`;
  await mkdir(join(process.env.WALLABY_MEDIA_DIR!, user.id, entry.id), { recursive: true });
  await writeFile(join(process.env.WALLABY_MEDIA_DIR!, relativePath), bytes);
  await db.entryImage.create({ data: { id, userId: user.id, entryId: entry.id, originalUrl: "https://media.example/a.png", contentType: "image/png", byteSize: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), relativePath } });
  return { user, entry, id, relativePath };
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
    expect((await get(`/media/${id}?access=${mediaAccess.mediaAccessToken(randomUUID(), { id: session.userId, mediaLinkVersion: 0 })}`)).status).toBe(404);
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
    const signed = mediaAccess.withMediaAccess(`/media/${id}`, { id: user.id, mediaLinkVersion: 0 });
    const response = await get(signed);
    expect(response.status).toBe(200);
    // A link signed for someone else's content (a path pasted into their article) opens nothing.
    expect((await get(mediaAccess.withMediaAccess(`/media/${id}`, { id: randomUUID(), mediaLinkVersion: 0 }))).status).toBe(404);
    expect(response.headers.get("cache-control")).toContain("private");
    // Moving the owner's link version on (feed rotation, a reset, signing out everywhere) cancels it.
    await dbModule.db.user.update({ where: { id: user.id }, data: { mediaLinkVersion: { increment: 1 } } });
    expect((await get(signed)).status).toBe(404);
  });

  it("is served to anyone while its entry is shared, and not after", async () => {
    const { entry, id } = await storedImage();
    session.userId = "";
    await dbModule.db.entry.update({ where: { id: entry.id }, data: { shareNonce: randomUUID(), shareTokenHash: randomUUID() } });
    const shared = await get(`/media/${id}`);
    expect(shared.status).toBe(200);
    expect(shared.headers.get("cache-control")).toBe("public, max-age=3600");
    await dbModule.db.entry.update({ where: { id: entry.id }, data: { shareNonce: null, shareTokenHash: null } });
    expect((await get(`/media/${id}`)).status).toBe(404);
  });

  it("is served as a small WebP thumbnail at one of a few widths", async () => {
    const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#336699" } }).png().toBuffer();
    const { user, id, relativePath } = await storedImage(png);
    session.userId = user.id;
    const thumbnail = await get(`/media/${id}?w=320`);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get("content-type")).toBe("image/webp");
    const etag = thumbnail.headers.get("etag")!;
    expect(etag).toMatch(/-w320"$/);
    const bytes = Buffer.from(await thumbnail.arrayBuffer());
    expect((await sharp(bytes).metadata()).width).toBe(320);
    // A page of cards asking at once makes it once.
    const together = await Promise.all([160, 160, 160].map(() => get(`/media/${id}?w=160`).then((response) => response.arrayBuffer())));
    expect(new Set(together.map((body) => Buffer.from(body).toString("base64"))).size).toBe(1);
    expect(bytes.length).toBeLessThan(png.length);
    // Made once, then kept beside the original.
    expect((await stat(join(process.env.WALLABY_MEDIA_DIR!, `${relativePath}.w320.webp`))).size).toBe(bytes.length);
    expect((await get(`/media/${id}?w=320`, { "if-none-match": etag })).status).toBe(304);
    // Other widths are not made: the original is served.
    const other = await get(`/media/${id}?w=321`);
    expect(other.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await other.arrayBuffer()).equals(png)).toBe(true);
  });

  it("serves the original when a thumbnail can't be made from it", async () => {
    const { user, id } = await storedImage();
    session.userId = user.id;
    const response = await get(`/media/${id}?w=320`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(await response.text()).toBe("not really a png");
    // Not tried again on every view.
    expect(await (await get(`/media/${id}?w=320`)).text()).toBe("not really a png");
  });

  it("keeps thumbnails of stored images when cleaning up, and removes ones left behind", async () => {
    const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#663399" } }).png().toBuffer();
    const { user, id, relativePath } = await storedImage(png);
    session.userId = user.id;
    expect((await get(`/media/${id}?w=160`)).status).toBe(200);
    const leftBehind = join(process.env.WALLABY_MEDIA_DIR!, user.id, "gone.png.w160.webp");
    await writeFile(leftBehind, "x");
    const images = await import("./article-images");
    await images.cleanupDownloadedImages();
    expect((await stat(join(process.env.WALLABY_MEDIA_DIR!, `${relativePath}.w160.webp`))).isFile()).toBe(true);
    await expect(stat(leftBehind)).rejects.toThrow();
  });
});
