import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { cssUrl, escapeHtml, escapeXml, lazyMedia, xmlCdata } from "./text";

describe("lazyMedia", () => {
  it("lets older articles' pictures and embeds load as they near the screen", () => {
    expect(lazyMedia('<p>a</p><img src="/media/x" alt="b"><IFRAME src="https://www.youtube.com/embed/y"></IFRAME>'))
      .toBe('<p>a</p><img loading="lazy" decoding="async" src="/media/x" alt="b"><IFRAME loading="lazy" src="https://www.youtube.com/embed/y"></IFRAME>');
    expect(lazyMedia('<img src="a" loading="eager" decoding="sync">')).toBe('<img src="a" loading="eager" decoding="sync">');
    expect(lazyMedia("<imgx><p>image</p>")).toBe("<imgx><p>image</p>");
  });
});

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

describe("escapeXml and xmlCdata", () => {
  it("drop what XML 1.0 forbids, so one scraped character cannot make a feed or export unreadable", () => {
    const scraped = "Title\u0000with\u000bcontrol\u001fcharacters￾ and a lone \uD800surrogate & <tag>";
    expect(escapeXml(scraped)).toBe("Titlewithcontrolcharacters and a lone �surrogate &amp; &lt;tag&gt;");
    expect(escapeXml("tab\tnewline\ncarriage\r kept, 😀 kept")).toBe("tab\tnewline\ncarriage\r kept, 😀 kept");
    expect(xmlCdata("a ]]> b\u0008")).toBe("a ]]]]><![CDATA[> b");
  });
});
