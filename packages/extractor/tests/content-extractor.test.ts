import { readFileSync } from "node:fs";
import { join } from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { ContentExtractor, parseSiteConfig } from "../src";

const articleText = `
  This is a substantial paragraph about durable personal knowledge systems. It contains enough prose for
  Readability to recognize it as the primary article rather than navigation or promotional chrome.
`.repeat(4);

describe("ContentExtractor", () => {
  it("skips non-node XPath results when a later selector can supply the content", () => {
    const config = parseSiteConfig("title: false()\ntitle: //h1\nbody: count(//article)\nbody: //article\nstrip: true()");
    const result = new ContentExtractor().process("<h1>Typed XPath results</h1><article><p>The later body rule still works.</p></article>", new URL("https://example.com/story"), config);

    expect(result.title).toBe("Typed XPath results");
    expect(result.html).toBe("<p>The later body rule still works.</p>");
    expect(result.isSuccess).toBe(true);
  });

  it("prefers site-config XPath rules and cleans the selected article", () => {
    const html = `<!doctype html><html lang="en"><head>
      <title>Fallback title</title>
      <meta property="og:title" content="OpenGraph title">
      <meta property="og:image" content="/cover.jpg">
    </head><body>
      <h1 class="headline">Configured title</h1>
      <div class="advert">Buy this</div>
      <article><p>${articleText}</p><img data-lazy-src="/photo.jpg"><a href="/more">More</a><script>alert(1)</script></article>
    </body></html>`;
    const config = parseSiteConfig(`
      title: //h1[@class='headline']
      body: //article
      strip_id_or_class: advert
      src_lazy_load_attr: data-lazy-src
      autodetect_on_failure: no
    `);

    const result = new ContentExtractor().process(html, new URL("https://example.com/story"), config);

    expect(result.title).toBe("Configured title");
    expect(result.image).toBe("https://example.com/cover.jpg");
    expect(result.html).toContain('src="https://example.com/photo.jpg"');
    expect(result.html).toContain('href="https://example.com/more"');
    expect(result.html).toContain('referrerpolicy="no-referrer"');
    expect(result.html).not.toContain("script");
    expect(result.isSuccess).toBe(true);
  });

  it("lets readers load an article's pictures and embeds as they near the screen", () => {
    const html = `<!doctype html><html><body><article><p>${articleText}</p>
      <img src="/a.jpg" loading="eager"><iframe src="https://www.youtube.com/embed/x" sandbox="allow-top-navigation allow-popups" allow="camera"></iframe></article></body></html>`;
    const config = parseSiteConfig("body: //article\nautodetect_on_failure: no");
    const result = new ContentExtractor().process(html, new URL("https://example.com/story"), config);
    const document = new JSDOM(result.html).window.document;
    expect(document.querySelector("img")?.getAttribute("loading")).toBe("lazy");
    expect(document.querySelector("img")?.getAttribute("decoding")).toBe("async");
    expect(document.querySelector("iframe")?.getAttribute("loading")).toBe("lazy");
    // The embed is sandboxed by Wallaby, whatever the page asked for.
    expect(document.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-presentation");
    expect(document.querySelector("iframe")?.hasAttribute("allow")).toBe(false);
  });

  it("extracts JSON-LD metadata and falls back to Readability", () => {
    const html = `<!doctype html><html lang="de"><head>
      <script type="application/ld+json">${JSON.stringify({
        "@type": "NewsArticle",
        headline: "JSON-LD headline",
        author: [{ name: "Ada Reader" }, { name: "Lin Writer" }],
        datePublished: "2025-03-02T10:30:00Z",
        image: { url: "https://cdn.example.com/image.jpg" },
      })}</script>
    </head><body><main><article><h1>Page heading</h1><p>${articleText}</p></article></main></body></html>`;

    const result = new ContentExtractor().process(html, new URL("https://example.com/knowledge"));

    expect(result.title).toBe("JSON-LD headline");
    expect(result.authors).toEqual(["Ada Reader", "Lin Writer"]);
    expect(result.date).toBe("2025-03-02T10:30:00.000Z");
    expect(result.language).toBe("de");
    expect(result.html).toContain("durable personal knowledge systems");
  });

  it("supports footnote links without rewriting Wikipedia articles", () => {
    const config = parseSiteConfig("body: //article\nautodetect_on_failure: no");
    const html = `<html><body><article><p>${articleText}<a href="/source">Source material</a></p></article></body></html>`;
    const result = new ContentExtractor().process(html, new URL("https://example.com/story"), config, {
      contentLinks: "footnotes",
      rewriteRelativeUrls: true,
      imgNoReferrer: true,
    });
    expect(result.html).toContain("wallaby-footnote-ref");
    expect(result.html).toContain("https://example.com/source");
    expect(result.html).toContain("wallaby-footnotes");
  });
});

describe("graby body semantics", () => {
  const options = { contentLinks: "preserve" as const, rewriteRelativeUrls: true, imgNoReferrer: false };
  const page = `<article>
    <p>${articleText}</p>
    <nav><a href="/a">Home</a> <a href="/b">World</a></nav>
    <form action="/subscribe"><input name="email"><button>Subscribe</button></form>
    <div class="related"><ul><li><a href="/1">Related one</a></li><li><a href="/2">Related two</a></li><li><a href="/3">Related three</a></li></ul></div>
    <aside><p>An aside graby keeps.</p></aside>
    <p></p>
  </article>`;

  it("prunes a configured body by default, as graby does", () => {
    const result = new ContentExtractor().process(page, new URL("https://example.com/story"), parseSiteConfig("body: //article"), options);
    expect(result.html).toContain("substantial paragraph");
    expect(result.html).toContain("An aside graby keeps.");
    for (const junk of ["<nav", "<form", "Subscribe", "Related one"]) expect(result.html).not.toContain(junk);
  });

  it("weighs classes as graby does, so Drupal's field-label-hidden content survives pruning (eatsmarter.de)", () => {
    const html = `<div class="recipe-printview"><div class="field field-name-field-preparation-steps field-type-field-collection field-label-hidden"><p>Den Salat waschen und den Strunk herausschneiden.</p><p>Die Wraps füllen.</p></div><div class="share-links"><a href="/f">Facebook</a> <a href="/t">Teilen</a></div></div>`;
    const result = new ContentExtractor().process(html, new URL("https://eatsmarter.de/rezepte/wraps"), parseSiteConfig("body: //div[contains(@class, 'recipe-printview')]"), options);
    expect(result.html).toContain("Strunk herausschneiden");
  });

  it("keeps everything when the config says prune: no", () => {
    const result = new ContentExtractor().process(page, new URL("https://example.com/story"), parseSiteConfig("body: //article\nprune: no"), options);
    for (const kept of ["Home", "Related one", "An aside graby keeps."]) expect(result.html).toContain(kept);
  });

  it("leaves skip_id_or_class elements in place while pruning (world.hey.com.txt)", () => {
    const config = parseSiteConfig(readFileSync(join(import.meta.dirname, "..", "..", "extractor-site-config", "configs", "world.hey.com.txt"), "utf8"));
    expect(config.skip_id_or_class).toEqual(["push_double--top", "push_double--ends"]);
    const html = `<article><p>${articleText}</p><div class="push_double--top"><a href="/1">One</a> <a href="/2">Two</a></div><div class="filler"><a href="/3">Three</a> <a href="/4">Four</a></div></article>`;
    const result = new ContentExtractor().process(html, new URL("https://world.hey.com/dhh/post"), config, options);
    expect(result.html).toContain("One");
    expect(result.html).not.toContain("Three");
  });

  it("does not repeat a body match nested inside another", () => {
    const html = `<div class="part"><p>${articleText}</p><div class="part"><p>Nested part appears once.</p></div></div>`;
    const result = new ContentExtractor().process(html, new URL("https://example.com/story"), parseSiteConfig("body: //div[@class='part']\nprune: no"), options);
    expect(result.html.split("Nested part appears once.")).toHaveLength(2);
  });
});

describe("Full-Text RSS directives graby leaves unimplemented", () => {
  const corpusConfig = (name: string) => parseSiteConfig(readFileSync(join(import.meta.dirname, "..", "..", "extractor-site-config", "configs", name), "utf8"));
  const options = { contentLinks: "preserve" as const, rewriteRelativeUrls: true, imgNoReferrer: false };

  it("turns <br><br>-separated text into paragraphs (baltimoresun.com.txt)", () => {
    const config = corpusConfig("baltimoresun.com.txt");
    expect(config.convert_double_br_tags).toBe(true);
    const html = `<div class="story"><h1>Harbor story</h1></div><div id="story-body-text">First paragraph of the story.<br><br>Second paragraph follows.<br />\n<br/>Third paragraph ends it.</div>`;
    const result = new ContentExtractor().process(html, new URL("https://www.baltimoresun.com/story"), config, options);
    const paragraphs = new JSDOM(result.html).window.document.querySelectorAll("p");
    expect([...paragraphs].map((p) => p.textContent?.trim())).toEqual(["Second paragraph follows.", "Third paragraph ends it."]);
    expect(result.html).toContain("First paragraph of the story.");
    expect(result.html).not.toContain("<br");
  });

  it("unwraps dissolved containers but keeps their content (acroswing.fr.txt)", () => {
    const config = corpusConfig("acroswing.fr.txt");
    config.body.push("//article");
    const html = `<article><p>${articleText}</p><ul class="video-gallery"><li><p>First clip caption</p></li><li><p>Second clip caption</p></li></ul></article>`;
    const result = new ContentExtractor().process(html, new URL("https://www.acroswing.fr/actualites/story.php"), config, options);
    expect(result.html).toContain("First clip caption");
    expect(result.html).toContain("Second clip caption");
    expect(result.html).not.toMatch(/<ul|<li/);
  });

  it("moves content from outside the configured body into it (ilounge.com.txt)", () => {
    const config = corpusConfig("ilounge.com.txt");
    expect(config.move_into).toEqual([{ target: "//div[@id='instapaper_para1']", source: "//div[@id='instapaper_body']" }]);
    const html = `<title>Luxa2 review | iLounge</title><div id="instapaper_para1"><p>The opening paragraph of the review.</p></div><div class="reviewinfo">Rated B+</div><div id="instapaper_body"><p>The rest of the review, which lives outside the first paragraph's container.</p></div>`;
    const result = new ContentExtractor().process(html, new URL("https://www.ilounge.com/index.php/reviews/entry/luxa2"), config, options);
    expect(result.html).toContain("The opening paragraph of the review.");
    expect(result.html).toContain("The rest of the review");
    expect(result.html).not.toContain("Rated B+");
    expect(result.html.indexOf("opening paragraph")).toBeLessThan(result.html.indexOf("The rest of the review"));
  });

  it("moves elements into the document body when the target is body (500px.com.txt)", () => {
    const config = parseSiteConfig("move_into(body): //div[@id='description']\nbody: //body");
    const html = `<html><head></head><body><main><p>${articleText}</p></main></body></html>`;
    const result = new ContentExtractor().process(html.replace("</html>", "<div id='description'><p>Out-of-body description</p></div></html>"), new URL("https://500px.com/photo/1"), config, options);
    expect(result.html).toContain("Out-of-body description");
  });

  it("evaluates zero-argument name() and local-name() as XPath 1.0 does (github.com.txt, thecode.media.txt)", () => {
    const github = corpusConfig("github.com.txt");
    expect(github.strip).toContain("//*[local-name()='svg'][@aria-hidden]");
    const html = `<div id="wiki-wrapper"><h1>Project wiki</h1></div><div id="wiki-body"><p>${articleText}</p><svg aria-hidden="true"><path d="M0"/></svg><svg role="img"><title>Diagram</title></svg></div>`;
    const result = new ContentExtractor().process(html, new URL("https://github.com/wallabag/wallabag/wiki/Page"), github, options);
    expect(result.title).toBe("Project wiki");
    expect(result.html).not.toContain('aria-hidden="true"');

    const headings = parseSiteConfig("body: //article\nprune: no\nstrip: //*[starts-with(name(), 'h') and contains(@class, 'wp-block-heading')]/@class");
    const styled = new ContentExtractor().process(`<article><h2 class="wp-block-heading">Section</h2><p>${articleText}</p></article>`, new URL("https://thecode.media/story"), headings, options);
    expect(styled.html).toContain("<h2>Section</h2>");
  });
});
