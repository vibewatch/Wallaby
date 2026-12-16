import { createHash, createHmac, randomBytes } from "node:crypto";

/**
 * An entry's public link (`/share/<token>`). The token is not stored: it is an HMAC of the entry and
 * a random nonce under a key derived from `AUTH_SECRET`, and only its SHA-256 is kept, for the lookup.
 * A copy of the database alone therefore opens no shared entry, while the owner can still be shown
 * the link at any time. Sharing again makes a new nonce, so a link that ended never works again.
 */

function shareKey(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) throw new Error("AUTH_SECRET is required to share entries");
  return createHash("sha256").update("wallaby:share:v1\0").update(secret).digest();
}

/** The token of [entryId]'s link made with [nonce]. */
export function shareToken(entryId: string, nonce: string): string {
  return createHmac("sha256", shareKey()).update(`${entryId}:${nonce}`).digest("base64url");
}

export function shareTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The columns that share [entryId] with a fresh link. */
export function newShare(entryId: string): { shareNonce: string; shareTokenHash: string } {
  const shareNonce = randomBytes(18).toString("base64url");
  return { shareNonce, shareTokenHash: shareTokenHash(shareToken(entryId, shareNonce)) };
}

/** The path of [entry]'s public link, or null when it isn't shared. */
export function sharePath(entry: { id: string; shareNonce: string | null }): string | null {
  return entry.shareNonce ? `/share/${shareToken(entry.id, entry.shareNonce)}` : null;
}

/** The shape a share link's token can have; anything else is looked up nowhere. */
export function isShareToken(value: string): boolean {
  return /^[\w-]{20,100}$/.test(value);
}
