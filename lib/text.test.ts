import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { cssUrl, escapeHtml } from "./text";

describe("cssUrl", () => {
  it("keeps a hostile image address inside a single background-image declaration", () => {
    const address = new URL('https://evil.example/a.png);position:fixed;inset:0;background:url("https://evil.example/b.png"\\').href;
    const markup = renderToStaticMarkup(createElement("div", { style: { backgroundImage: cssUrl(address) } }));
    const element = new JSDOM(markup).window.document.querySelector("div")!;

    expect(element.style.position).toBe("");
    expect(element.style.inset ?? "").toBe("");
    // jsdom drops quoted urls containing escapes, so the value itself is checked as markup.
    expect(markup).toBe('<div style="background-image:url(&quot;https://evil.example/a.png);position:fixed;inset:0;background:url(%22https://evil.example/b.png%22/&quot;)"></div>');
  });

  it("escapes line breaks that would otherwise end the CSS string", () => {
    expect(cssUrl("https://a.example/\n\"x")).toBe('url("https://a.example/\\a \\22 x")');
  });
});

describe("escapeHtml", () => {
  it("escapes markup and attribute delimiters", () => {
    expect(escapeHtml(`<img src="x" onerror='1'>&`)).toBe("&lt;img src=&quot;x&quot; onerror=&#039;1&#039;&gt;&amp;");
  });
});
