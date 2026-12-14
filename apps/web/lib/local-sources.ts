import { createHash } from "node:crypto";

/**
 * Entries that did not come from a web page (an uploaded PDF, a newsletter) still need a unique
 * address. They get one under the reserved `.invalid` top-level domain (RFC 2606), which can
 * never resolve, so nothing tries to fetch it and no real site can collide with it.
 */
const UPLOAD_HOST = "upload.wallaby.invalid";
const NEWSLETTER_HOST = "newsletter.wallaby.invalid";
const BOOK_HOST = "book.wallaby.invalid";

/** Every book's address starts with this. */
export const BOOK_PREFIX = `https://${BOOK_HOST}/`;

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The same file uploaded twice is the same entry. */
export function uploadUrl(bytes: Uint8Array): string {
  return `https://${UPLOAD_HOST}/${sha256(bytes)}`;
}

/** One address per Message-ID, so a newsletter is saved once however often it is seen. */
export function newsletterUrl(messageId: string): string {
  return `https://${NEWSLETTER_HOST}/${sha256(messageId.trim().replace(/^<|>$/g, "").toLowerCase())}`;
}

/** One entry per book: the same title and author, in any case or spacing, is the same book. */
export function bookUrl(title: string, author: string): string {
  const key = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  return `${BOOK_PREFIX}${sha256(`${key(title)}\n${key(author)}`)}`;
}

export type LocalSource = "upload" | "newsletter" | "book";

export function localSourceOf(url: string): LocalSource | null {
  try {
    const { hostname } = new URL(url);
    return hostname === UPLOAD_HOST ? "upload" : hostname === NEWSLETTER_HOST ? "newsletter" : hostname === BOOK_HOST ? "book" : null;
  } catch {
    return null;
  }
}
