import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { serializeEntry, serializeExportEntry } from "@/lib/entry-serializer";
import { mediaAccessToken, verifyMediaAccess, withMediaAccess } from "@/lib/media-access";

const imageId = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";
const day = 24 * 60 * 60 * 1_000;

beforeEach(() => { vi.stubEnv("AUTH_SECRET", "a test secret that is long enough to sign with"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("signed media links", () => {
  it("open the image they were made for until they expire, one to two weeks on", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    const token = mediaAccessToken(imageId, now);
    expect(verifyMediaAccess(imageId, token, now)).toBe(true);
    expect(verifyMediaAccess(imageId, token, now + 6 * day)).toBe(true);
    expect(verifyMediaAccess(imageId, token, now + 15 * day)).toBe(false);
    expect(verifyMediaAccess("2b4e28ba-2fa1-41d2-883f-0016d3cca427", token, now)).toBe(false);
  });

  it("stay the same within a week, so clients can cache them", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    expect(mediaAccessToken(imageId, now + 60_000)).toBe(mediaAccessToken(imageId, now));
  });

  it("refuse tampered, malformed, or unsigned access", () => {
    const now = Date.now();
    const [expires, signature] = mediaAccessToken(imageId, now)!.split(".");
    expect(verifyMediaAccess(imageId, `${Number(expires) + 86_400}.${signature}`, now)).toBe(false);
    expect(verifyMediaAccess(imageId, `${expires}.${signature.slice(1)}x`, now)).toBe(false);
    expect(verifyMediaAccess(imageId, "nonsense", now)).toBe(false);
    expect(verifyMediaAccess(imageId, null, now)).toBe(false);
    vi.stubEnv("AUTH_SECRET", "another secret that is also long enough here");
    expect(verifyMediaAccess(imageId, `${expires}.${signature}`, now)).toBe(false);
  });

  it("are written into article HTML for every stored image, and only those", () => {
    const html = `<p><img src="/media/${imageId}" srcset="/media/${imageId} 2x"><img src="https://elsewhere.example/media/${imageId}"><a href="/media/not-an-id">x</a></p>`;
    const signed = withMediaAccess(html, Date.now());
    expect(signed.match(/\/media\/[0-9a-f-]{36}\?access=\d+\.[\w-]+/g)).toHaveLength(2);
    expect(signed).toContain(`https://elsewhere.example/media/${imageId}"`);
    expect(signed).toContain(`/media/not-an-id`);
    // Already signed links are left alone.
    expect(withMediaAccess(signed, Date.now())).toBe(signed);
  });
});

describe("entries in API responses", () => {
  const entry = {
    id: "e1", url: "https://example.com/a", originUrl: null, title: "A", summary: null, domainName: "example.com", language: null, readingTime: 1,
    previewPicture: `/media/${imageId}`, publishedAt: null, publishedBy: [], archived: false, archivedAt: null, starred: false, starredAt: null,
    readingProgress: 0, listenParagraph: null, listenedAt: null, isNotParsed: false, snapshotUrl: null, snapshotAt: null, shareToken: null,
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
