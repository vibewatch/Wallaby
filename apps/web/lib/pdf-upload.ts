import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, posix } from "node:path";

import { extractPdf, PdfTimeoutError, PdfTooLongError, ScannedPdfError } from "@wallaby/extractor";

import { getMediaRoot, resolveMediaPath } from "@/lib/article-images";
import { db } from "@/lib/db";
import { connectTags, finalizeEntryCreation, hashUrl, mergeIntoExistingEntry, readingTime } from "@/lib/entries";
import { uploadUrl } from "@/lib/local-sources";
import { stripHtml } from "@/lib/text";
import { guessTextLanguage } from "@/lib/text-language";

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_PAGES = 500;

/** `WALLABY_PDF_MAX_BYTES` and `WALLABY_PDF_MAX_PAGES` bound what one upload may hold. */
export function pdfUploadLimits(env: Record<string, string | undefined> = process.env): { maxBytes: number; maxPages: number } {
  const positive = (value: string | undefined, fallback: number) => {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : fallback;
  };
  return { maxBytes: positive(env.WALLABY_PDF_MAX_BYTES, DEFAULT_MAX_BYTES), maxPages: positive(env.WALLABY_PDF_MAX_PAGES, DEFAULT_MAX_PAGES) };
}

/** Why an uploaded file was not saved, with the API code and status that report it. */
export class PdfUploadError extends Error {
  constructor(readonly code: "pdf_scanned" | "pdf_too_large" | "pdf_invalid", message: string, readonly status: 413 | 415 | 422) {
    super(message);
    this.name = "PdfUploadError";
  }
}

function isPdf(bytes: Uint8Array): boolean {
  // The header may follow up to 1 KB of junk, which readers tolerate.
  return Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-");
}

/**
 * Saves an uploaded PDF: its text becomes the entry's article, and the file itself is kept in the
 * media directory so it can be downloaded again. The same file uploaded twice is one entry, whose
 * tags are merged. A scan with no text layer is refused rather than saved empty.
 */
export async function savePdfUpload(userId: string, input: { bytes: Uint8Array; filename?: string | null; tags?: string[] }) {
  const limits = pdfUploadLimits();
  if (input.bytes.byteLength > limits.maxBytes) throw new PdfUploadError("pdf_too_large", `This PDF is larger than the ${Math.floor(limits.maxBytes / 1024 / 1024)} MB limit`, 413);
  if (!isPdf(input.bytes)) throw new PdfUploadError("pdf_invalid", "This file is not a PDF", 415);

  const url = uploadUrl(input.bytes);
  const existing = await db.entry.findUnique({ where: { userId_urlHash: { userId, urlHash: hashUrl(url) } }, select: { id: true } });
  if (existing) {
    await mergeIntoExistingEntry(userId, existing.id, { tags: input.tags });
    return { entryId: existing.id, created: false as const };
  }

  let pdf: Awaited<ReturnType<typeof extractPdf>>;
  try {
    pdf = await extractPdf(input.bytes, { maxPages: limits.maxPages });
  } catch (error) {
    if (error instanceof ScannedPdfError) throw new PdfUploadError("pdf_scanned", error.message, 422);
    if (error instanceof PdfTooLongError) throw new PdfUploadError("pdf_too_large", error.message, 413);
    if (error instanceof PdfTimeoutError) throw new PdfUploadError("pdf_too_large", error.message, 413);
    throw new PdfUploadError("pdf_invalid", "Wallaby could not read this PDF. It may be damaged or password-protected.", 422);
  }

  const name = cleanFilename(input.filename);
  const text = stripHtml(pdf.html);
  const entry = await db.entry.create({
    data: {
      userId,
      uid: randomBytes(12).toString("base64url").slice(0, 23),
      title: (pdf.title || name.replace(/\.pdf$/i, "") || "PDF").slice(0, 1_000),
      url,
      givenUrl: url,
      urlHash: hashUrl(url),
      content: pdf.html,
      summary: pdf.summary,
      publishedAt: pdf.date ? new Date(pdf.date) : null,
      publishedBy: pdf.authors,
      mimeType: "application/pdf",
      language: guessTextLanguage(text),
      readingTime: readingTime(text),
      originalName: name,
      tags: { connectOrCreate: connectTags(userId, input.tags ?? []) },
    },
    select: { id: true },
  });
  try {
    const relativePath = originalPdfPath(userId, entry.id);
    await writeMediaFile(relativePath, input.bytes);
    await db.entry.update({ where: { id: entry.id }, data: { originalPath: relativePath } });
  } catch (error) {
    await db.entry.delete({ where: { id: entry.id } }).catch(() => undefined);
    throw error;
  }
  await finalizeEntryCreation(userId, entry.id);
  return { entryId: entry.id, created: true as const };
}

/** Kept in the entry's own media directory, which is removed with the entry. */
function originalPdfPath(userId: string, entryId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(userId) || !/^[A-Za-z0-9_-]+$/.test(entryId)) throw new Error("Invalid media owner");
  return posix.join(userId, entryId, "original.pdf");
}

async function writeMediaFile(relativePath: string, bytes: Uint8Array): Promise<void> {
  const path = resolveMediaPath(relativePath, getMediaRoot());
  await mkdir(dirname(path), { recursive: true, mode: 0o750 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o640 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function readOriginalFile(relativePath: string): Promise<Buffer> {
  return readFile(resolveMediaPath(relativePath, getMediaRoot()));
}

/** A display name only: no directories, no control characters, at most 200 characters. */
function cleanFilename(value: string | null | undefined): string {
  const base = (value ?? "").split(/[\\/]/).at(-1) ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f"]/g, "").trim().slice(0, 200);
  return clean || "document.pdf";
}

/** Re-reads a stored upload, for a refetch of an entry that has no web page. */
export async function reextractOriginalPdf(relativePath: string) {
  const bytes = await readOriginalFile(relativePath);
  return extractPdf(new Uint8Array(bytes), { maxPages: pdfUploadLimits().maxPages });
}
