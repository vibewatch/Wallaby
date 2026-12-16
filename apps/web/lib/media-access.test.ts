import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { serializeEntry, serializeExportEntry } from "@/lib/entry-serializer";
import { mediaAccessToken, mediaThumbnail, mediaThumbnailSet, verifyMediaAccess, withMediaAccess } from "@/lib/media-access";

const imageId = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";
const day = 24 * 60 * 60 * 1_000;
const u1 = { id: "u1", mediaLinkVersion: 0 };
const u2 = { id: "u2", mediaLinkVersion: 0 };

beforeEach(() => { vi.stubEnv("AUTH_SECRET", "a test secret that is long enough to sign with"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("mediaThumbnail", () => {
  it("asks for a small copy of a stored image, and leaves other addresses alone", () => {
    expect(mediaThumbnail(`/media/${imageId}`, 640)).toBe(`/media/${imageId}?w=640`);
    expect(mediaThumbnail(`/media/${imageId}?access=1.x`, 640)).toBe(`/media/${imageId}?access=1.x`);
    expect(mediaThumbnail(`https://elsewhere.example/media/${imageId}`, 640)).toBe(`https://elsewhere.example/media/${imageId}`);
    expect(mediaThumbnail("https://cdn.example/a.jpg", 320)).toBe("https://cdn.example/a.jpg");
    expect(mediaThumbnailSet(`/media/${imageId}`)).toBe(`/media/${imageId}?w=160 160w, /media/${imageId}?w=320 320w, /media/${imageId}?w=640 640w`);
    expect(mediaThumbnailSet("https://cdn.example/a.jpg")).toBeUndefined();
  });
});

describe("signed media links", () => {
  it("open the image they were made for until they expire, one to two weeks on", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    const token = mediaAccessToken(imageId, u1, now);
    expect(verifyMediaAccess(imageId, u1, token, now)).toBe(true);
    expect(verifyMediaAccess(imageId, u1, token, now + 6 * day)).toBe(true);
    expect(verifyMediaAccess(imageId, u1, token, now + 15 * day)).toBe(false);
    expect(verifyMediaAccess("2b4e28ba-2fa1-41d2-883f-0016d3cca427", u1, token, now)).toBe(false);
    // Signed in one reader's content, a path to another reader's image opens nothing.
    expect(verifyMediaAccess(imageId, u2, token, now)).toBe(false);
  });

  it("last half a year to a year in private feeds, which readers keep", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    const token = mediaAccessToken(imageId, u1, now, 180);
    expect(verifyMediaAccess(imageId, u1, token, now + 179 * day)).toBe(true);
    expect(verifyMediaAccess(imageId, u1, token, now + 361 * day)).toBe(false);
  });

  it("stay the same within a week, so clients can cache them", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    expect(mediaAccessToken(imageId, u1, now + 60_000)).toBe(mediaAccessToken(imageId, u1, now));
  });

  it("refuse tampered, malformed, or unsigned access", () => {
    const now = Date.now();
    const [expires, signature] = mediaAccessToken(imageId, u1, now)!.split(".");
    expect(verifyMediaAccess(imageId, u1, `${Number(expires) + 86_400}.${signature}`, now)).toBe(false);
    expect(verifyMediaAccess(imageId, u1, `${expires}.${signature.slice(1)}x`, now)).toBe(false);
    expect(verifyMediaAccess(imageId, u1, "nonsense", now)).toBe(false);
    expect(verifyMediaAccess(imageId, u1, null, now)).toBe(false);
    vi.stubEnv("AUTH_SECRET", "another secret that is also long enough here");
    expect(verifyMediaAccess(imageId, u1, `${expires}.${signature}`, now)).toBe(false);
  });

  it("stop working once the owner's link version moves on", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    const token = mediaAccessToken(imageId, u1, now);
    expect(verifyMediaAccess(imageId, { ...u1, mediaLinkVersion: 1 }, token, now)).toBe(false);
    expect(mediaAccessToken(imageId, { ...u1, mediaLinkVersion: 1 }, now)).not.toBe(token);
  });

  it("are written into article HTML for every stored image, and only those", () => {
    const html = `<p><img src="/media/${imageId}" srcset="/media/${imageId} 2x"><img src="https://elsewhere.example/media/${imageId}"><a href="/media/not-an-id">x</a></p>`;
    const signed = withMediaAccess(html, u1);
    expect(signed.match(/\/media\/[0-9a-f-]{36}\?access=\d+\.[\w-]+/g)).toHaveLength(2);
    expect(signed).toContain(`https://elsewhere.example/media/${imageId}"`);
    expect(signed).toContain(`/media/not-an-id`);
    // Already signed links are left alone.
    expect(withMediaAccess(signed, u1)).toBe(signed);
  });
});

describe("entries in API responses", () => {
  const entry = {
    id: "e1", userId: "u1", user: { mediaLinkVersion: 0 }, url: "https://example.com/a", originUrl: null, title: "A", summary: null, domainName: "example.com", language: null, readingTime: 1,
    previewPicture: `/media/${imageId}`, publishedAt: null, publishedBy: [], archived: false, archivedAt: null, starred: false, starredAt: null,
    readingProgress: 0, listenParagraph: null, listenedAt: null, isNotParsed: false, snapshotUrl: null, snapshotAt: null, shareNonce: null,
    createdAt: new Date(), updatedAt: new Date(), tags: [], content: `<img src="/media/${imageId}">`,
  };

  it("carry signed image links; exports keep the plain paths", () => {
    const api = serializeEntry(entry, { content: true });
    expect(api.content).toMatch(/\?access=/);
    expect(api.previewImage).toMatch(/\?access=/);
    const exported = serializeExportEntry({ ...entry, annotations: [] });
    expect(exported.content).toBe(`<img src="/media/${imageId}">`);
    expect(exported.previewImage).toBe(`/media/${imageId}`);
  });
});
