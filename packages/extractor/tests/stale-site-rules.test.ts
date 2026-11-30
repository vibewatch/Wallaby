import { describe, expect, it } from "vitest";

import { Extractor, type Fetcher } from "../src";

const article = `${"The article's own paragraph, long enough to read. ".repeat(12)}`;

function page(body: string): Fetcher {
  return {
    async fetch(url) {
      return { body: `<html><head><title>Page title</title></head><body>${body}</body></html>`, url: url.toString(), status: 200, headers: { "content-type": "text/html" }, mimeType: "text/html" };
    },
  };
}

describe("stale site rules", () => {
  it("fall back to generic detection when a redesign made them strip the article, keeping the site's title", async () => {
    // As on matt.might.net today: the strip rule written for the old layout now removes the article itself.
    const extractor = new Extractor({
      fetcher: page(`<h1>The site's heading</h1><div class="post"><p>${article}</p><p>${article}</p></div>`),
      siteConfigs: { "example.com.txt": "title: //h1\nstrip: //h1/following-sibling::div" },
    });
    const content = await extractor.fetchContent("https://example.com/story");
    expect(content.isNotParsed).toBe(false);
    expect(content.html).toContain("The article's own paragraph");
    expect(content.title).toBe("The site's heading");
  });

  it("fall back when the body rule matches only an empty element", async () => {
    const extractor = new Extractor({
      fetcher: page(`<div class="article__main"> </div><article><p>${article}</p><p>${article}</p></article>`),
      siteConfigs: { "example.com.txt": "body: //div[@class='article__main']" },
    });
    expect((await extractor.fetchContent("https://example.com/story")).html).toContain("The article's own paragraph");
  });

  it("are kept when they select only an image, as for a comic", async () => {
    const extractor = new Extractor({
      fetcher: page(`<aside><p>${article}</p><p>${article}</p></aside><div id="comic"><img src="https://example.com/strip.png" alt=""></div>`),
      siteConfigs: { "example.com.txt": "body: //div[@id='comic']" },
    });
    const content = await extractor.fetchContent("https://example.com/strip");
    expect(content.html).toContain("strip.png");
    expect(content.html).not.toContain("The article's own paragraph");
  });

  it("are kept when the site config turns automatic detection off", async () => {
    const extractor = new Extractor({
      fetcher: page(`<h1>The site's heading</h1><div class="post"><p>${article}</p><p>${article}</p></div>`),
      siteConfigs: { "example.com.txt": "autodetect_on_failure: no\nstrip: //h1/following-sibling::div\nbody: //div[@class='post']" },
    });
    expect((await extractor.fetchContent("https://example.com/story")).isNotParsed).toBe(true);
  });
});
