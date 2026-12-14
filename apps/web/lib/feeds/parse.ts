import { JSDOM } from "jsdom";

import { escapeXml } from "@/lib/text";

export type FeedItemData = {
  /** The item's own id (guid, Atom id), or its link when it has none. */
  id: string;
  url: string;
  title: string | null;
  publishedAt: Date | null;
  authors: string[];
};

export type ParsedFeed = { title: string | null; siteUrl: string | null; items: FeedItemData[] };

/** Feeds hold at most this many items that Wallaby looks at; very long feeds are archives, not news. */
const MAXIMUM_ITEMS = 500;

function xmlDocument(xml: string): Document | null {
  try {
    const { document } = new JSDOM(xml, { contentType: "application/xml" }).window;
    return document.querySelector("parsererror") ? null : document;
  } catch {
    return null;
  }
}

function children(parent: Element, name: string): Element[] {
  return Array.from(parent.children).filter((child) => child.localName === name);
}

function childText(parent: Element, ...names: string[]): string | null {
  for (const name of names) {
    const text = children(parent, name)[0]?.textContent?.replace(/\s+/g, " ").trim();
    if (text) return text;
  }
  return null;
}

function httpUrl(value: string | null | undefined, base: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim(), base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function date(value: string | null): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Atom's `rel="alternate"` link, or its first link without a `rel`. */
function atomLink(parent: Element, base: string): string | null {
  const links = children(parent, "link");
  const link = links.find((candidate) => (candidate.getAttribute("rel") ?? "alternate") === "alternate" && /html|^$/.test(candidate.getAttribute("type") ?? "")) ?? links.find((candidate) => !candidate.getAttribute("rel"));
  return httpUrl(link?.getAttribute("href"), base);
}

/**
 * Reads RSS 2.0, RSS 1.0 (RDF), and Atom 1.0. Returns null for anything else, such as an HTML
 * page. Items without a usable http(s) link are left out: there would be nothing to save.
 */
export function parseFeed(xml: string, baseUrl: string): ParsedFeed | null {
  const document = xmlDocument(xml.trimStart());
  const root = document?.documentElement;
  if (!root) return null;

  if (root.localName === "feed") {
    const base = root.getAttribute("xml:base") ? httpUrl(root.getAttribute("xml:base"), baseUrl) ?? baseUrl : baseUrl;
    const items = children(root, "entry").slice(0, MAXIMUM_ITEMS).flatMap((entry): FeedItemData[] => {
      const url = atomLink(entry, base);
      if (!url) return [];
      return [{
        id: childText(entry, "id") ?? url,
        url,
        title: childText(entry, "title"),
        publishedAt: date(childText(entry, "published", "updated")),
        authors: children(entry, "author").map((author) => childText(author, "name")).filter((name): name is string => Boolean(name)),
      }];
    });
    return { title: childText(root, "title"), siteUrl: atomLink(root, base), items };
  }

  const channel = root.localName === "rss" ? children(root, "channel")[0] : root.localName === "RDF" ? children(root, "channel")[0] : null;
  if (!channel) return null;
  // RSS 1.0 puts items beside the channel; RSS 2.0 inside it.
  const itemParent = root.localName === "RDF" ? root : channel;
  const items = children(itemParent, "item").slice(0, MAXIMUM_ITEMS).flatMap((item): FeedItemData[] => {
    const guid = children(item, "guid")[0];
    const permalink = guid && guid.getAttribute("isPermaLink") !== "false" ? httpUrl(guid.textContent, baseUrl) : null;
    const url = httpUrl(childText(item, "link"), baseUrl) ?? permalink ?? httpUrl(item.getAttribute("rdf:about"), baseUrl);
    if (!url) return [];
    const author = childText(item, "creator", "author");
    return [{
      id: guid?.textContent?.trim() || item.getAttribute("rdf:about") || url,
      url,
      title: childText(item, "title"),
      publishedAt: date(childText(item, "pubDate", "date", "published")),
      authors: author ? [author] : [],
    }];
  });
  return { title: childText(channel, "title"), siteUrl: httpUrl(childText(channel, "link"), baseUrl), items };
}

const feedTypes = new Set(["application/rss+xml", "application/atom+xml", "application/rdf+xml", "application/feed+xml", "application/xml", "text/xml"]);

/** The feeds an HTML page announces with `<link rel="alternate">`, in page order. */
export function discoverFeeds(html: string, pageUrl: string): string[] {
  const { document } = new JSDOM(html.slice(0, 2_000_000)).window;
  const found: string[] = [];
  for (const link of Array.from(document.querySelectorAll("link[rel][href]"))) {
    const rel = (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    const type = (link.getAttribute("type") ?? "").toLowerCase().split(";")[0].trim();
    if (!rel.includes("alternate") || !feedTypes.has(type)) continue;
    const url = httpUrl(link.getAttribute("href"), pageUrl);
    if (url && !found.includes(url)) found.push(url);
  }
  return found;
}

export type OpmlOutline = { url: string; title: string | null; siteUrl: string | null };

/** Every outline with an `xmlUrl`, at any depth (folders are flattened). */
export function parseOpml(xml: string): OpmlOutline[] | null {
  const document = xmlDocument(xml.trimStart());
  if (!document || document.documentElement.localName !== "opml") return null;
  const outlines: OpmlOutline[] = [];
  for (const outline of Array.from(document.getElementsByTagName("outline"))) {
    const url = httpUrl(outline.getAttribute("xmlUrl"), "https://invalid.invalid/");
    if (!url || outlines.some((existing) => existing.url === url)) continue;
    outlines.push({ url, title: outline.getAttribute("title") || outline.getAttribute("text") || null, siteUrl: httpUrl(outline.getAttribute("htmlUrl"), url) });
  }
  return outlines;
}

export function buildOpml(title: string, feeds: { url: string; title: string; siteUrl: string | null }[], now = new Date()): string {
  const outlines = feeds.map((feed) => `    <outline type="rss" text="${escapeXml(feed.title)}" title="${escapeXml(feed.title)}" xmlUrl="${escapeXml(feed.url)}"${feed.siteUrl ? ` htmlUrl="${escapeXml(feed.siteUrl)}"` : ""}/>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head>\n    <title>${escapeXml(title)}</title>\n    <dateCreated>${now.toUTCString()}</dateCreated>\n  </head>\n  <body>\n${outlines.join("\n")}\n  </body>\n</opml>\n`;
}
