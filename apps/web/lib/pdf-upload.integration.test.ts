import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("..", import.meta.url).pathname;
const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

/** The route handler authenticates whoever the test says is signed in. */
const signedIn = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/api-auth", () => ({
  authenticateApiRequest: async () => signedIn.userId,
  unauthorized: () => Response.json({ error: { code: "access_denied", message: "Authentication required" } }, { status: 401 }),
}));

const saved: Record<string, string | undefined> = {};
let directory: string;
let db: typeof import("@/lib/db").db;
let uploads: typeof import("@/lib/pdf-upload");
let images: typeof import("@/lib/article-images");
let entriesRoute: typeof import("@/app/api/entries/route");
let userId: string;

async function pdfWith(lines: string[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const page = pdf.addPage([612, 792]);
  page.drawText("Harbour Notes", { x: 72, y: 700, size: 20, font });
  lines.forEach((line, index) => page.drawText(line, { x: 72, y: 660 - index * 30, size: 11, font }));
  return pdf.save();
}

beforeAll(async () => {
  directory = join(".test-runs", `pdf-upload-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "uploads.db")}`;
  for (const [name, value] of Object.entries({ DATABASE_URL: databaseUrl, WALLABY_MEDIA_DIR: resolve(directory, "media") })) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  uploads = await import("@/lib/pdf-upload");
  images = await import("@/lib/article-images");
  entriesRoute = await import("@/app/api/entries/route");
  userId = (await db.user.create({ data: { username: `pdf-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
  signedIn.userId = userId;
});

afterAll(async () => {
  await db?.$disconnect();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(directory, { recursive: true, force: true });
});

describe("PDF uploads", () => {
  it("saves the article with page markers, keeps the original, and applies tagging rules", async () => {
    await db.taggingRule.create({ data: { userId, rule: 'mimetype = "application/pdf"', tags: ["pdf"] } });
    const bytes = await pdfWith(["The tide rises twice a day.", "Pilots read the water."]);
    const result = await uploads.savePdfUpload(userId, { bytes, filename: "notes/harbour.pdf", tags: ["research"] });
    expect(result.created).toBe(true);
    const entry = await db.entry.findUniqueOrThrow({ where: { id: result.entryId }, include: { tags: true } });
    expect(entry.title).toBe("Harbour Notes");
    expect(entry.content).toContain('<h2 data-page="1">Harbour Notes</h2>');
    expect(entry.content).toContain('<p data-page="1">The tide rises twice a day.</p>');
    expect(entry.originalName).toBe("harbour.pdf");
    expect(entry.tags.map((tag) => tag.label).sort()).toEqual(["pdf", "research"]);
    const original = await uploads.readOriginalFile(entry.originalPath!);
    expect(new Uint8Array(original)).toEqual(bytes);

    // The same file again is the same entry, with the new tags merged.
    const again = await uploads.savePdfUpload(userId, { bytes, filename: "copy.pdf", tags: ["later"] });
    expect(again).toEqual({ entryId: entry.id, created: false });
    expect((await db.entry.findUniqueOrThrow({ where: { id: entry.id }, include: { tags: true } })).tags.map((tag) => tag.label)).toContain("later");

    // Deleting the entry deletes the original, and image cleanup leaves originals alone meanwhile.
    expect((await images.cleanupDownloadedImages({ dryRun: true })).orphanFiles).toBe(0);
    const path = images.resolveMediaPath(entry.originalPath!);
    await images.deleteEntriesWithMedia(userId, { id: entry.id });
    await expect(access(path)).rejects.toThrow();
  });

  it("refuses scans, non-PDFs, and files over the limits without saving anything", async () => {
    const before = await db.entry.count({ where: { userId } });
    const blank = await PDFDocument.create();
    blank.addPage();
    await expect(uploads.savePdfUpload(userId, { bytes: await blank.save() })).rejects.toMatchObject({ code: "pdf_scanned", status: 422, message: "This PDF is a scan; text recognition isn't supported yet" });
    await expect(uploads.savePdfUpload(userId, { bytes: new TextEncoder().encode("<html>not a pdf</html>") })).rejects.toMatchObject({ code: "pdf_invalid", status: 415 });
    vi.stubEnv("WALLABY_PDF_MAX_BYTES", "100");
    await expect(uploads.savePdfUpload(userId, { bytes: await pdfWith(["Too big."]) })).rejects.toMatchObject({ code: "pdf_too_large", status: 413 });
    vi.unstubAllEnvs();
    expect(await db.entry.count({ where: { userId } })).toBe(before);
  });

  it("refuses a chunked upload over the limit without reading the rest of it", async () => {
    const boundary = "wallaby-test-boundary";
    const head = new TextEncoder().encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\n`);
    let pulled = 0;
    let cancelled = false;
    // No Content-Length: the body arrives in 64 KB chunks, far more of them than the limit allows.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(pulled === 1 ? head : new Uint8Array(64 * 1024).fill(32));
        if (pulled === 10_000) controller.close();
      },
      cancel() { cancelled = true; },
    });
    vi.stubEnv("WALLABY_PDF_MAX_BYTES", String(1024 * 1024));
    const before = await db.entry.count({ where: { userId } });
    const response = await entriesRoute.POST(new Request("https://read.example/api/entries", {
      method: "POST",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      body,
      duplex: "half",
    } as RequestInit));
    vi.unstubAllEnvs();
    expect(response.status).toBe(413);
    expect((await response.json()).error.code).toBe("pdf_too_large");
    expect(pulled).toBeLessThan(40);
    expect(cancelled).toBe(true);
    expect(await db.entry.count({ where: { userId } })).toBe(before);
  });

  it("saves a chunked upload within the limit", async () => {
    const form = new FormData();
    form.set("file", new File([Buffer.from(await pdfWith(["Sent without a length."]))], "chunked.pdf", { type: "application/pdf" }));
    const encoded = new Response(form);
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.byteLength; offset += 1024) controller.enqueue(bytes.slice(offset, offset + 1024));
        controller.close();
      },
    });
    const response = await entriesRoute.POST(new Request("https://read.example/api/entries", {
      method: "POST",
      headers: { "content-type": encoded.headers.get("content-type")! },
      body,
      duplex: "half",
    } as RequestInit));
    expect(response.status).toBe(201);
    expect((await response.json()).title).toBe("Harbour Notes");
  });
});
