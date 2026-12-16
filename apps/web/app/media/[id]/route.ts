import { readEntryImage, readEntryThumbnail, thumbnailWidth } from "@/lib/article-images";
import { authenticateApiRequest } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { mediaIdPattern, verifyMediaAccess, type MediaOwner } from "@/lib/media-access";

export const runtime = "nodejs";

type MediaRouteContext = { params: Promise<{ id: string }> };
type Access = "owner" | "signed" | "shared";

/**
 * A stored article image. It is served to its owner (signed in, or with an API token), to anyone
 * with a signed link from the API (lib/media-access.ts), or to anyone when its entry is shared;
 * otherwise it is not found, so an image id alone reveals nothing. `?w=160|320|640` serves a
 * WebP thumbnail of it, for covers and tiles, instead of the full-size original.
 */
export async function GET(request: Request, { params }: MediaRouteContext) {
  const { id } = await params;
  if (!mediaIdPattern.test(id)) return notFound();
  const image = await db.entryImage.findUnique({ where: { id }, include: { entry: { select: { shareNonce: true } }, user: { select: { id: true, mediaLinkVersion: true } } } });
  if (!image) return notFound();
  const access = await accessTo(request, image.id, image.user, Boolean(image.entry.shareNonce));
  if (!access) return notFound();
  const width = thumbnailWidth(new URL(request.url).searchParams.get("w"));
  const contentType = width ? "image/webp" : image.contentType;
  const etag = width ? `"${image.sha256}-w${width}"` : `"${image.sha256}"`;
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: mediaHeaders(contentType, etag, access) });
  }
  try {
    if (width) {
      const thumbnail = await readEntryThumbnail(image.relativePath, width).catch(() => null);
      if (thumbnail) return new Response(new Uint8Array(thumbnail), { status: 200, headers: mediaHeaders(contentType, etag, access) });
    }
    const bytes = await readEntryImage(image.relativePath);
    const original = `"${image.sha256}"`;
    return new Response(new Uint8Array(bytes), { status: 200, headers: mediaHeaders(image.contentType, original, access) });
  } catch {
    return notFound();
  }
}

export async function HEAD(request: Request, context: MediaRouteContext) {
  const response = await GET(request, context);
  return new Response(null, { status: response.status, headers: response.headers });
}

async function accessTo(request: Request, imageId: string, owner: MediaOwner, shared: boolean): Promise<Access | null> {
  if (verifyMediaAccess(imageId, owner, new URL(request.url).searchParams.get("access"))) return "signed";
  if (await authenticateApiRequest(request).catch(() => null) === owner.id) return "owner";
  return shared ? "shared" : null;
}

function notFound(): Response {
  // Not cached: the same address may be found once its owner signs in.
  return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
}

// Next.js sets Content-Length itself and drops one supplied by a route.
function mediaHeaders(contentType: string, etag: string, access: Access): HeadersInit {
  return {
    // An image's bytes never change under its id. Only a shared entry's images may sit in shared
    // caches, and only for an hour, so turning sharing off takes effect.
    "cache-control": access === "shared" ? "public, max-age=3600" : "private, max-age=31536000, immutable",
    "content-security-policy": "default-src 'none'; sandbox",
    "content-type": contentType,
    etag,
    vary: "Cookie, Authorization",
    "x-content-type-options": "nosniff",
  };
}
