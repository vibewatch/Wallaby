import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { ContentExtractor, SiteConfig } from "../src";
import { createDom } from "../src/dom";

const fixture = `<!doctype html><html><head><title>T</title><meta name="author" content="A. Writer"></head><body>
  <header id="top"><h1 class="title">Heading</h1><a rel="author" href="/a">Ann</a></header>
  <main><article id="story" class="post entry">
    <h2>One</h2><p class="lead">First <b>bold</b> text.</p><!-- note --><p>Second</p>
    <div class="share"><a href="/s">Share</a></div>
    <h2>Two</h2><p data-x="1">Third</p><p>Fourth <span>inner</span></p>
    <figure><img src="/i.png" alt="pic"><figcaption>Cap</figcaption></figure>
  </article><aside class="related"><p>Aside</p></aside></main>
  <footer><p>Foot</p></footer></body></html>`;

const expressions = [
  "//p", "//p | //h2", "//h2 | //p[@class='lead'] | //aside", "(//p)[2]", "(//p)[last()]", "//article/*", "//article/node()",
  "//article/text()", "//comment()", "//p[2]", "//article/p[position() > 1]", "//h2/following-sibling::p[1]",
  "//p[@data-x]/preceding-sibling::*", "//span/ancestor::*", "//span/ancestor-or-self::p", "//p/preceding::h2[1]",
  "//figure/following::p", "//@href", "//a/@href | //img/@src", "//*[contains(concat(' ',normalize-space(@class),' '),' entry ')]//p",
  "count(//p)", "string(//h1)", "boolean(//aside)", "//meta[@name='author']/@content", "//body//*[self::p or self::h2][3]",
  "//div[@class='share'] | //aside | //footer", "//article//*[not(self::p)]", "//p[span]", "//p[last()]",
];

function select(document: Document, expression: string): string[] | string | number | boolean {
  const result = document.evaluate(expression, document, null, 0, null);
  if (result.resultType === 1) return result.numberValue;
  if (result.resultType === 2) return result.stringValue;
  if (result.resultType === 3) return result.booleanValue;
  const nodes: string[] = [];
  for (let node = result.iterateNext(); node; node = result.iterateNext()) nodes.push(`${node.nodeName}:${node.textContent ?? (node as Attr).value}`);
  return nodes;
}

describe("vendored XPath engine", () => {
  it.each(expressions)("selects what jsdom's own engine selects for %s", (expression) => {
    const native = new JSDOM(fixture).window.document;
    const vendored = createDom(fixture).window.document;
    expect(select(vendored, expression)).toEqual(select(native, expression));
  });

  it("extracts a book-length page with thousands of sibling paragraphs in linear time", () => {
    // jsdom's engine walked every previous sibling for each node it sorted: this page took over a minute.
    const paragraphs = Array.from({ length: 8_000 }, (_, index) => `<p class="text">Paragraph ${index} of a very long chapter.</p>`).join("");
    const html = `<!doctype html><html><body><div id="book">${paragraphs}</div></body></html>`;
    const config = new SiteConfig();
    config.body = ["//div[@id='book']"];
    config.strip = ["//p[@class='missing'] | //div[@class='ads']", "//body/div/p[position() > 7999]"];
    config.prune = false;
    const started = performance.now();
    const result = new ContentExtractor().process(html, new URL("https://93.184.216.34/book"), config, { contentLinks: "preserve", rewriteRelativeUrls: true, imgNoReferrer: true });
    expect(result.isSuccess).toBe(true);
    expect(result.html).toContain("Paragraph 7998");
    expect(result.html).not.toContain("Paragraph 7999");
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 60_000);
});
