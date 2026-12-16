import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Stored article images (`/media/<id>`) are served only to their owner, for a shared entry, or
 * with a signed link. The phone apps show articles in web views that load images without the
 * API token, and download them for offline reading without it, so the API's entries carry
 * signed links: `/media/<id>?access=<expires>.<signature>`.
 *
 * A link stays the same for a week (so clients can cache it) and works for one to two weeks; a
 * private feed's links, which feed readers keep for good, for half a year to a year. The signature
 * is an HMAC of the image id, its owner, the owner's link version and the expiry under a key derived
 * from `AUTH_SECRET`, so a link signed in one reader's content never opens another reader's image,
 * and raising the version (a new feed address, a password reset, signing out everywhere) cancels
 * every link already handed out.
 */

/** Whose images a link opens: the owner, and the version their links are signed with. */
export type MediaOwner = { id: string; mediaLinkVersion: number };

const day = 24 * 60 * 60;
export const mediaLinkDays = { api: 7, feed: 180 } as const;
const mediaId = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
/** A path on this instance (not a URL elsewhere that happens to contain `/media/`), not yet signed. */
const unsignedMediaPath = new RegExp(`(?<=^|["'\\s,(=])/media/(${mediaId})(?![\\w?-])`, "gi");

export const mediaIdPattern = new RegExp(`^${mediaId}$`, "i");
const storedImagePath = new RegExp(`^/media/${mediaId}$`, "i");

/**
 * [source] as a thumbnail [width] pixels wide when it is a stored image on this instance
 * (`/media/<id>?w=640`), which the media route makes once as a small WebP; any other address as
 * it is. Covers need a few hundred pixels, not the article's full-size original.
 */
export function mediaThumbnail(source: string, width: 160 | 320 | 640): string {
  return storedImagePath.test(source) ? `${source}?w=${width}` : source;
}

/** Every thumbnail of a stored image, as a `srcset` the browser picks the smallest sharp one from; undefined for other addresses. */
export function mediaThumbnailSet(source: string): string | undefined {
  return storedImagePath.test(source) ? ([160, 320, 640] as const).map((width) => `${source}?w=${width} ${width}w`).join(", ") : undefined;
}

function signingKey(): Buffer | null {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) return null;
  return createHash("sha256").update("wallaby:media:v1\0").update(secret).digest();
}

function signature(key: Buffer, imageId: string, owner: MediaOwner, expires: number): string {
  return createHmac("sha256", key).update(`${imageId.toLowerCase()}:${owner.id}:${owner.mediaLinkVersion}:${expires}`).digest("base64url").slice(0, 32);
}

/** The `access` value for [imageId] of [owner], or null without a signing secret. */
export function mediaAccessToken(imageId: string, owner: MediaOwner, now = Date.now(), days: number = mediaLinkDays.api): string | null {
  const key = signingKey();
  if (!key) return null;
  const bucket = days * day;
  const expires = (Math.floor(now / 1_000 / bucket) + 2) * bucket;
  return `${expires}.${signature(key, imageId, owner, expires)}`;
}

/** Whether [token] opens [imageId], whose owner is [owner]. */
export function verifyMediaAccess(imageId: string, owner: MediaOwner, token: string | null | undefined, now = Date.now()): boolean {
  const key = signingKey();
  const match = /^(\d{1,12})\.([\w-]{32})$/.exec(token ?? "");
  if (!key || !match) return false;
  const expires = Number(match[1]);
  if (expires * 1_000 <= now) return false;
  const expected = Buffer.from(signature(key, imageId, owner, expires));
  const offered = Buffer.from(match[2]);
  return expected.length === offered.length && timingSafeEqual(expected, offered);
}

/**
 * [html] (or an image path) of [owner]'s content with each stored image's path signed. Paths to
 * someone else's images get links that open nothing.
 */
export function withMediaAccess(html: string, owner: MediaOwner, { now = Date.now(), days = mediaLinkDays.api }: { now?: number; days?: number } = {}): string {
  return html.replace(unsignedMediaPath, (path, imageId: string) => {
    const token = mediaAccessToken(imageId, owner, now, days);
    return token ? `${path}?access=${token}` : path;
  });
}
