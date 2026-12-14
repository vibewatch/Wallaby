/**
 * Where "Open original" leads: the uploaded file for an upload, nowhere for a newsletter (its
 * address is only an identifier, see `local-sources.ts`), and the page itself otherwise.
 */
export function originalHref(entry: { id: string; url: string; originalPath?: string | null }): string | null {
  if (entry.originalPath) return `/api/entries/${entry.id}/original`;
  try { return new URL(entry.url).hostname.endsWith(".wallaby.invalid") ? null : entry.url; }
  catch { return null; }
}
