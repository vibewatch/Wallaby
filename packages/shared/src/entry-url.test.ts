import { describe, expect, it } from "vitest";

import { InvalidEntryUrlError, parseEntryUrl } from "./entry-url";

describe("parseEntryUrl", () => {
  it("accepts what people paste", () => {
    expect(parseEntryUrl("  https://example.com/story ").href).toBe("https://example.com/story");
    expect(parseEntryUrl("HTTP://Example.com/a?b=1#c").href).toBe("http://example.com/a?b=1");
    expect(parseEntryUrl("example.com/story").href).toBe("https://example.com/story");
    expect(parseEntryUrl("example.com:8080/story").href).toBe("https://example.com:8080/story");
    expect(parseEntryUrl("example.com:8080").href).toBe("https://example.com:8080/");
    expect(parseEntryUrl("feed://example.com/rss").href).toBe("https://example.com/rss");
    expect(parseEntryUrl("https://[2001:db8::1]/x").hostname).toBe("[2001:db8::1]");
  });

  it("saves the same article once, wherever it was shared from", () => {
    expect(parseEntryUrl("https://example.com/post?utm_source=x&utm_medium=social&id=4#comments").href).toBe("https://example.com/post?id=4");
    expect(parseEntryUrl("https://example.com/post?fbclid=abc&gclid=def&mc_cid=1").href).toBe("https://example.com/post");
    expect(parseEntryUrl("https://x.com/someone/status/1?s=20&t=abc").href).toBe("https://x.com/someone/status/1");
    expect(parseEntryUrl("https://youtu.be/abc?si=xyz&t=42").href).toBe("https://youtu.be/abc?t=42");
    // Other sites' `s` is a real parameter, and app routes in the fragment are the page.
    expect(parseEntryUrl("https://example.com/search?s=kotlin").href).toBe("https://example.com/search?s=kotlin");
    expect(parseEntryUrl("https://example.com/#/notes/7").href).toBe("https://example.com/#/notes/7");
    expect(parseEntryUrl("https://example.com/#!/notes/7").href).toBe("https://example.com/#!/notes/7");
  });

  it.each([
    ["", /Enter the address/],
    ["   ", /Enter the address/],
    ["ftp://example.com/file", /not ftp: links/],
    ["javascript:alert(1)", /not javascript: links/],
    ["mailto:reader@example.com", /not mailto: links/],
    ["data:text/html,<p>x</p>", /not data: links/],
    ["https://user:secret@example.com/", /username or password/],
    ["https://reader@example.com/", /username or password/],
    ["https://exa mple.com/", /does not look like a web address/],
    ["intranet", /missing a domain name/],
    [`https://example.com/${"a".repeat(9_000)}`, /too long/],
  ])("rejects %j", (input, message) => {
    expect(() => parseEntryUrl(input)).toThrow(InvalidEntryUrlError);
    expect(() => parseEntryUrl(input)).toThrow(message);
  });
});
