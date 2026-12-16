import { Readability } from "@mozilla/readability";
import { JSDOM, VirtualConsole } from "jsdom";
import sanitizeHtml from "sanitize-html";

import { createDom } from "./dom";
import { escapeHtml } from "./html";
import type { ExtractedContent } from "./types";
import { SiteConfig } from "./types";
import { absoluteUrl } from "./url";
import { normalizeXPath } from "./xpath";

/**
 * Fetched pages routinely carry CSS jsdom cannot parse, and jsdom reports each
 * failure with the whole stylesheet. A console with no listeners keeps those
 * internals out of the server log; extraction never depends on them.
 */
const quietConsole = new VirtualConsole();

type Metadata = {
  title: string | null;
  image: string | null;
  language: string | null;
  date: string | null;
  authors: string[];
  body: string | null;
};

export interface ContentExtractorOptions {
  contentLinks: "preserve" | "footnotes" | "remove";
  rewriteRelativeUrls: boolean;
  imgNoReferrer: boolean;
  xssFilter?: boolean;
}

// Mirrors ContentExtractorConfig::$src_lazy_load_attributes plus per-site src_lazy_load_attr.
const defaultLazyAttributes = ["data-src", "data-lazy-src", "data-original", "data-sources", "data-hi-res-src", "data-srcset"];

export class ContentExtractor {
  hasXPathMatch(html: string, url: URL, pattern: string | null): boolean {
    if (!pattern) return false;
    const document = createDom(html, { url: url.toString(), contentType: "text/html", virtualConsole: quietConsole }).window.document;
    return evaluateNodes(document, pattern).length > 0;
  }

  findHostUsingFingerprints(html: string, fingerprints: Record<string, string>): string | null {
    for (const [pattern, host] of Object.entries(fingerprints)) {
      try {
        if (new RegExp(pattern, "is").test(html)) return host;
      } catch {
        // A custom invalid fingerprint is ignored like a malformed site XPath.
      }
    }
    return null;
  }

  process(html: string, url: URL, siteConfig = new SiteConfig(), options: ContentExtractorOptions = defaultOptions): ExtractedContent {
    let source = html;
    if (siteConfig.find_string.length === siteConfig.replace_string.length) {
      siteConfig.find_string.forEach((find, index) => {
        source = source.split(find).join(siteConfig.replace_string[index] ?? "");
      });
    }

    // Text laid out with <br><br> instead of paragraphs; the parser closes and reopens the paragraphs this yields.
    if (siteConfig.convert_double_br_tags) source = source.replace(/<br\b[^>]*>(?:\s|&nbsp;)*<br\b[^>]*>/gi, "</p><p>");

    const dom = createDom(source, { url: url.toString(), contentType: "text/html", virtualConsole: quietConsole });
    const { document } = dom.window;
    this.applyLazyImages(document, siteConfig);
    const metadata = extractMetadata(document, siteConfig);

    const nativeAd = siteConfig.native_ad_clue.some((pattern) => evaluateNodes(document, pattern).length > 0);
    const nextPageUrl = findLinkedUrl(document, siteConfig.next_page_link, url, siteConfig.if_page_contains.next_page_link);
    const singlePageUrl = findLinkedUrl(document, siteConfig.single_page_link, url, siteConfig.if_page_contains.single_page_link);

    for (const [tag, pattern] of Object.entries(siteConfig.wrap_in)) {
      for (const node of evaluateNodes(document, pattern)) {
        if (!(node instanceof dom.window.Element)) continue;
        const wrapper = document.createElement(tag);
        node.parentNode?.insertBefore(wrapper, node);
        wrapper.appendChild(node);
      }
    }

    for (const pattern of siteConfig.strip) removeNodes(document, pattern);
    for (const value of siteConfig.strip_id_or_class) {
      const clean = value.replace(/["']/g, "");
      for (const element of document.querySelectorAll(`[id], [class]`)) {
        if (element.id.split(/\s+/).includes(clean) || element.classList.contains(clean)) element.remove();
      }
    }
    for (const value of siteConfig.strip_image_src) {
      const clean = value.replace(/["']/g, "");
      for (const image of document.querySelectorAll("img")) if (image.getAttribute("src")?.includes(clean)) image.remove();
    }
    for (const element of document.querySelectorAll(".entry-unrelated, .instapaper_ignore, [style*='display:none'], [style*='visibility:hidden']")) element.remove();
    for (const pattern of siteConfig.dissolve) {
      for (const node of evaluateNodes(document, pattern)) {
        if (node instanceof dom.window.Element) node.replaceWith(...node.childNodes);
      }
    }
    for (const { target, source: pattern } of siteConfig.move_into) {
      // `body` names the document body, as in `move_into(body): …`; anything else is an XPath expression.
      const destination = target === "body" ? document.body : firstNode(document, target);
      if (!(destination instanceof dom.window.Element)) continue;
      for (const node of evaluateNodes(document, pattern)) {
        if (node instanceof dom.window.Element && !node.contains(destination)) destination.appendChild(node);
      }
    }
    // strip empty <a> elements (no child elements and no text)
    for (const anchor of [...document.querySelectorAll("a")]) {
      if (anchor.children.length === 0 && !cleanText(anchor.textContent)) anchor.remove();
    }

    let title = firstStringRemove(document, siteConfig.title) ?? metadata.title;
    let authors = firstStrings(document, siteConfig.author);
    if (!authors.length) authors = metadata.authors;
    let date = firstStringRemove(document, siteConfig.date) ?? metadata.date;
    let body = firstBody(document, siteConfig.body, siteConfig.usePrune(), siteConfig.skip_id_or_class) ?? metadata.body;

    const hasTitleRules = siteConfig.title.length > 0;
    const hasBodyRules = siteConfig.body.length > 0;
    const hasDateRules = siteConfig.date.length > 0;
    const hasAuthorRules = siteConfig.author.length > 0;
    let detectTitle = !title && (!hasTitleRules || siteConfig.autodetectOnFailure());
    let detectBody = !body && (!hasBodyRules || siteConfig.autodetectOnFailure());
    let detectDate = !date && (!hasDateRules || siteConfig.autodetectOnFailure());
    let detectAuthor = !authors.length && (!hasAuthorRules || siteConfig.autodetectOnFailure());

    // hNews microformat
    if (detectTitle || detectBody || detectDate || detectAuthor) {
      const hentry = firstNode(document, classQuery("hentry"));
      if (hentry instanceof dom.window.Element) {
        if (detectTitle) {
          const value = textFromScopedClass(document, hentry, "entry-title");
          if (value) { title = value; detectTitle = false; }
        }
        if (detectDate) {
          const value = scopedText(document, hentry, ".//time[@pubdate or @pubDate] | .//abbr[contains(concat(' ',normalize-space(@class),' '),' published ')]");
          if (value) { date = value; detectDate = false; }
        }
        if (detectAuthor) {
          const found = hnewsAuthors(document, hentry);
          if (found.length) { authors = found; detectAuthor = false; }
        }
        if (detectBody) {
          const value = scopedBody(document, hentry, ".//*[contains(concat(' ',normalize-space(@class),' '),' entry-content ')]");
          if (value) { body = value; detectBody = false; }
        }
      }
    }

    if (detectTitle) {
      const value = textFromScopedClass(document, document, "instapaper_title");
      if (value) { title = value; detectTitle = false; }
    }
    if (detectBody) {
      const value = scopedBody(document, document, "//*[contains(concat(' ',normalize-space(@class),' '),' instapaper_body ')]");
      if (value) { body = value; detectBody = false; }
    }
    if (detectBody) {
      const value = scopedBody(document, document, "//*[@itemprop='articleBody']");
      if (value) { body = value; detectBody = false; }
    }
    if (detectAuthor) {
      const relAuthors = evaluateNodes(document, "//a[contains(concat(' ',normalize-space(@rel),' '),' author ')]")
        .map((node) => cleanText(node.textContent)).filter(Boolean) as string[];
      if (relAuthors.length) authors = [...authors, ...relAuthors];
      const metaAuthors = evaluateNodes(document, '//meta[@name="author"]/@content')
        .map((node) => cleanText(node.nodeValue)).filter(Boolean) as string[];
      if (metaAuthors.length) authors = [...authors, ...metaAuthors];
    }
    if (detectDate) {
      const value = scopedText(document, document, "//time[@pubdate or @pubDate]");
      if (value) date = value;
    }

    // Readability fallback for title and/or body only when still missing
    if (detectTitle || detectBody) {
      const article = new Readability(document.cloneNode(true) as Document, { keepClasses: true }).parse();
      if (detectTitle && article?.title) title = cleanText(article.title);
      if (detectBody && article?.content) body = article.content;
      if (detectTitle && !title) title = cleanText(article?.title) || null;
    }

    date = validateDate(date);

    const finalTitle = cleanText(title ?? document.title) || null;
    const finalAuthors = uniqueStrings(authors);
    const language = cleanText(metadata.language) || null;
    const image = absoluteUrl(metadata.image, url);

    const preparedBody = body ?? "";
    const cleaned = preparedBody ? cleanupHtml(preparedBody, url, options, finalTitle, siteConfig.post_strip_attr) : "";
    const summary = excerpt(createDom(cleaned, { virtualConsole: quietConsole }).window.document.body.textContent ?? "");

    return {
      title: finalTitle,
      html: cleaned,
      summary,
      language,
      date,
      authors: finalAuthors,
      image,
      isNativeAd: nativeAd,
      nextPageUrl,
      singlePageUrl,
      isSuccess: cleaned.trim().length > 0,
    };
  }

  cleanupHtml(html: string, url: URL, options: ContentExtractorOptions = defaultOptions): string {
    const config = new SiteConfig();
    config.body = ["//body"];
    // Saved HTML was already chosen by a reader or an earlier extraction; keep all of it.
    config.prune = false;
    const extracted = this.process(html, url, config, options);
    return extracted.html || cleanupHtml(html, url, options);
  }

  validateDate(value: string | null | undefined): string | null {
    return validateDate(value);
  }

  private applyLazyImages(document: Document, config: SiteConfig): void {
    const attributes = [...new Set([config.src_lazy_load_attr, ...defaultLazyAttributes].filter(Boolean) as string[])];
    for (const image of [...document.querySelectorAll("img")]) {
      const present = attributes.filter((attribute) => image.hasAttribute(attribute));
      if (!present.length) continue;

      // WordPress lazy-load plugin keeps the real markup inside a following <noscript>.
      const sibling = image.nextElementSibling;
      if (sibling && sibling.tagName.toLowerCase() === "noscript") {
        const fragment = JSDOM.fragment(sibling.innerHTML);
        sibling.replaceWith(fragment);
        image.remove();
        continue;
      }

      for (const attribute of present) {
        const key = attribute === "data-srcset" ? "srcset" : "src";
        const value = image.getAttribute(attribute);
        image.removeAttribute(attribute);
        if (value) image.setAttribute(key, value);
      }
    }
  }
}

const defaultOptions: ContentExtractorOptions = {
  contentLinks: "preserve",
  rewriteRelativeUrls: true,
  imgNoReferrer: true,
};

function extractMetadata(document: Document, config: SiteConfig): Metadata {
  const meta = (selector: string) => document.querySelector<HTMLMetaElement>(selector)?.content?.trim() || null;
  const ogImage =
    firstNonDataImage(meta('meta[property="og:image"]'), meta('meta[property="og:image:url"]'), meta('meta[property="og:image:secure_url"]'));
  // html[lang] and DC.language take precedence over og:locale (mirrors ContentExtractor ordering).
  const htmlLang = document.documentElement.getAttribute("lang")?.trim() || null;
  const dcLanguage = meta('meta[name="DC.language"]');
  const metadata: Metadata = {
    title: meta('meta[property="og:title"]'),
    image: ogImage,
    language: htmlLang ?? dcLanguage ?? meta('meta[property="og:locale"]'),
    date: meta('meta[property="article:modified_time"]') ?? meta('meta[property="article:published_time"]'),
    authors: [],
    body: null,
  };
  // article:published_time overrides article:modified_time when both present.
  const published = meta('meta[property="article:published_time"]');
  if (published) metadata.date = published;

  if (config.skip_json_ld) return metadata;
  const ignoredTypes = new Set(["Organization", "WebSite", "Person", "VideoGame"]);
  const ignoredNames = new Set<string>();
  const candidateNames: string[] = [];
  for (const script of document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]')) {
    let raw: unknown;
    try {
      raw = JSON.parse(script.textContent ?? "");
    } catch {
      continue; // Invalid JSON-LD is common and must not prevent extraction.
    }
    for (const data of flattenJsonLd(raw)) {
      const type = Array.isArray(data["@type"]) ? data["@type"] : [data["@type"]];
      if (type.some((value) => typeof value === "string" && ignoredTypes.has(value))) {
        const name = stringValue(data.name);
        if (name) ignoredNames.add(name);
        continue;
      }
      if (stringValue(data.dateModified)) metadata.date = stringValue(data.dateModified);
      if (stringValue(data.datePublished)) metadata.date = stringValue(data.datePublished);
      metadata.authors.push(...extractAuthors(data.author));
      const image = extractImage(data.image);
      if (image) metadata.image ??= image;
      const articleBody = stringValue(data.articleBody);
      if (articleBody) metadata.body = `<p>${escapeHtml(articleBody)}</p>`;
      const headline = stringValue(data.headline);
      if (headline) candidateNames.push(headline);
      const name = stringValue(data.name);
      if (name) candidateNames.push(name);
    }
  }
  for (const name of candidateNames) {
    if (!ignoredNames.has(name)) metadata.title = metadata.title ?? name;
  }
  metadata.authors = uniqueStrings(metadata.authors);
  return metadata;
}

function firstNonDataImage(...values: (string | null)[]): string | null {
  for (const value of values) {
    if (value && !/^data:image/i.test(value)) return value;
  }
  return null;
}

function flattenJsonLd(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(flattenJsonLd);
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  return [record, ...flattenJsonLd(record["@graph"])];
}

function stringValue(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (Array.isArray(value)) return stringValue(value[0]);
  return null;
}

function extractAuthors(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(extractAuthors);
  if (value && typeof value === "object") {
    const name = (value as Record<string, unknown>).name;
    if (typeof name === "string") return [name];
    if (Array.isArray(name)) return name.filter((entry): entry is string => typeof entry === "string");
    return [];
  }
  return [];
}

function extractImage(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return extractImage(value[0]);
  if (value && typeof value === "object") return stringValue((value as Record<string, unknown>).url);
  return null;
}

function evaluate(document: Document, pattern: string, context: Node = document): XPathResult | null {
  try {
    return document.evaluate(normalizeXPath(pattern), context, null, document.defaultView?.XPathResult.ANY_TYPE ?? 0, null);
  } catch {
    return null;
  }
}

function evaluateNodes(document: Document, pattern: string, context: Node = document): Node[] {
  return evaluateResultNodes(evaluate(document, pattern, context));
}

function evaluateResultNodes(result: XPathResult | null): Node[] {
  if (!result) return [];
  const nodes: Node[] = [];
  if (result.resultType === 4 || result.resultType === 5) {
    let node: Node | null;
    while ((node = result.iterateNext())) nodes.push(node);
  } else if (result.resultType === 6 || result.resultType === 7) {
    for (let index = 0; index < result.snapshotLength; index++) {
      const node = result.snapshotItem(index);
      if (node) nodes.push(node);
    }
  } else if ((result.resultType === 8 || result.resultType === 9) && result.singleNodeValue) nodes.push(result.singleNodeValue);
  return nodes;
}

function evaluateResultFirstNode(result: XPathResult): Node | null {
  if (result.resultType === 4 || result.resultType === 5) return result.iterateNext();
  if (result.resultType === 6 || result.resultType === 7) return result.snapshotItem(0);
  return result.resultType === 8 || result.resultType === 9 ? result.singleNodeValue : null;
}

function firstNode(document: Document, pattern: string, context: Node = document): Node | null {
  const result = evaluate(document, pattern, context);
  return result ? evaluateResultFirstNode(result) : null;
}

// Extract the first matching string and remove the matched node from the tree,
// mirroring ContentExtractor::extractEntityFromPattern so titles/dates don't linger in the body.
function firstStringRemove(document: Document, patterns: string[]): string | null {
  for (const pattern of patterns) {
    const result = evaluate(document, pattern);
    if (!result) continue;
    if (result.resultType === 2) {
      const value = cleanText(result.stringValue);
      if (value) return value;
      continue;
    }
    const node = evaluateResultFirstNode(result);
    const value = cleanText(node?.textContent);
    if (value) {
      node?.parentNode?.removeChild(node);
      return value;
    }
  }
  return null;
}

function firstStrings(document: Document, patterns: string[]): string[] {
  for (const pattern of patterns) {
    const result = evaluate(document, pattern);
    if (!result) continue;
    if (result.resultType === 2) {
      const value = cleanText(result.stringValue);
      if (value) return [value];
    }
    const nodes = evaluateNodes(document, pattern);
    const values = nodes.map((node) => cleanText(node.textContent)).filter(Boolean) as string[];
    if (values.length) {
      for (const node of nodes) node.parentNode?.removeChild(node);
      return values;
    }
  }
  return [];
}

/**
 * The first body rule that matches wins, as in graby. Each matched element is
 * pruned unless the config says `prune: no`, and a match nested inside one
 * already taken is skipped so its text is not repeated.
 */
function firstBody(document: Document, patterns: string[], prune: boolean, skip: string[] = []): string | null {
  const Element = document.defaultView!.Element;
  for (const pattern of patterns) {
    const result = evaluate(document, pattern);
    if (result?.resultType === 2) {
      const value = result.stringValue.trim();
      if (value) return value;
      continue;
    }
    const nodes = evaluateResultNodes(result);
    if (!nodes.length) continue;
    if (nodes.length === 1 && nodes[0] instanceof Element) {
      if (prune) pruneBody(document, nodes[0], skip);
      return nodes[0].outerHTML;
    }
    const taken: Node[] = [];
    for (const node of nodes) {
      if (!node.parentNode || taken.some((outer) => outer.contains(node))) continue;
      if (prune && node instanceof Element) pruneBody(document, node, skip);
      taken.push(node);
    }
    const wrapper = document.createElement("div");
    for (const node of taken) wrapper.append(node.cloneNode(true));
    return wrapper.innerHTML;
  }
  return null;
}

type ReadabilityCleaner = {
  _clean(element: Element, tag: string): void;
  _cleanStyles(element: Element): void;
  _cleanHeaders(element: Element): void;
  _cleanConditionally(element: Element, tag: string): void;
  _markDataTables(element: Element): void;
  _removeNodes(nodes: ArrayLike<Node>, keep?: (node: Node, index: number, list: ArrayLike<Node>) => boolean): void;
  _getClassWeight(element: Element): number;
};

/**
 * php-readability's class and id weighting (j0k3r/php-readability, Apache-2.0),
 * which decides what graby's pruning keeps. Mozilla's own patterns differ: its
 * negative list includes "hidden", for instance, which would discard Drupal's
 * ubiquitous `field-label-hidden` content fields.
 */
const weightPatterns = {
  negative: /bottom|stat|info|discuss|e[-]?mail|comment|reply|log.{2}(n|ed)|sign|single|combx|com-|contact|_nav|link|media|promo|\bad-|related|scroll|shoutbox|sidebar|sponsor|shopping|teaser|recommend/i,
  positive: /read|full|article|body|\bcontent|contain|entry|main|markdown|media|page|attach|pagination|post|text|blog|story/i,
  unlikely: /-ad-|ai2html|banner|breadcrumbs|combx|comment|community|cover-wrap|disqus|extra|footer|gdpr|header|legends|menu|related|remark|replies|rss|shoutbox|sidebar|skyscraper|social|sponsor|supplemental|ad-break|agegate|pagination|pager|popup|yom-remote/i,
  maybe: /article\b|contain|\bcontent|column|general|detail|shadow|lightbox|blog|body|entry|main|page|footnote|element/i,
};

function attributeWeight(element: Element, attribute: "class" | "id"): number {
  const value = element.getAttribute(attribute)?.trim();
  if (!value) return 0;
  // "header" also names section headings, so it does not count against h1–h6.
  const unlikely = /^h[1-6]$/i.test(element.tagName) ? value.replace(/header/gi, "") : value;
  return (weightPatterns.negative.test(value) ? -25 : 0) + (weightPatterns.positive.test(value) ? 25 : 0)
    + (weightPatterns.unlikely.test(unlikely) ? -5 : 0) + (weightPatterns.maybe.test(value) ? 5 : 0);
}

/**
 * graby prunes a site-config body with php-readability's prepArticle; configs
 * whose content suffers opt out with `prune: no`. These are the same steps in
 * the same order, using Mozilla Readability's cleaners (internal to the pinned
 * 0.6.0 release). Mozilla's own prepArticle is not used because it also drops
 * asides, footers, and share blocks, which graby keeps.
 *
 * `skip_id_or_class` exempts elements from pruning: an exempt element, what it
 * contains, and the ancestors that hold it are never removed.
 */
function pruneBody(document: Document, element: Element, skip: string[] = []): void {
  const cleaner = new Readability(document) as unknown as ReadabilityCleaner;
  cleaner._getClassWeight = (node) => attributeWeight(node, "class") + attributeWeight(node, "id");
  const exempt = skip.length ? [...element.querySelectorAll("[id], [class]")].filter((candidate) =>
    skip.some((value) => candidate.id === value || candidate.classList.contains(value))) : [];
  if (exempt.length) {
    const remove = cleaner._removeNodes.bind(cleaner);
    cleaner._removeNodes = (nodes, keep) => remove(nodes, (node, index, list) =>
      !exempt.some((protectedNode) => protectedNode === node || node.contains(protectedNode) || protectedNode.contains(node))
      && (!keep || keep.call(cleaner, node, index, list)));
  }
  for (const tag of ["style", "script"]) cleaner._clean(element, tag);
  cleaner._cleanStyles(element);
  // Collapse runs of line breaks into one, as php-readability's killBreaks does.
  for (const br of [...element.querySelectorAll("br")]) {
    let next = br.nextSibling;
    while (next && next.nodeType === 3 && !next.textContent?.trim()) next = next.nextSibling;
    if (next instanceof document.defaultView!.Element && next.tagName === "BR") br.remove();
  }
  // _clean keeps video embeds inside object and iframe elements, as php-readability's clean does.
  for (const tag of ["input", "button", "nav", "object", "iframe", "canvas", "h1"]) cleaner._clean(element, tag);
  const h2s = element.getElementsByTagName("h2");
  if (h2s.length === 1 && cleanText(h2s[0].textContent).length < 100) cleaner._clean(element, "h2");
  cleaner._cleanHeaders(element);
  cleaner._markDataTables(element);
  for (const tag of ["form", "table", "ul", "div"]) cleaner._cleanConditionally(element, tag);
  for (const paragraph of [...element.getElementsByTagName("p")]) {
    if (!paragraph.querySelector("img, embed, object, video, audio, iframe") && !paragraph.textContent?.replace(/\s+/g, "")) paragraph.remove();
  }
}

function classQuery(className: string): string {
  return `//*[contains(concat(' ',normalize-space(@class),' '),' ${className} ')]`;
}

function scopedText(document: Document, context: Node, pattern: string): string | null {
  const node = firstNode(document, pattern, context);
  const value = cleanText(node?.textContent);
  if (value) {
    node?.parentNode?.removeChild(node);
    return value;
  }
  return null;
}

function textFromScopedClass(document: Document, context: Node, className: string): string | null {
  return scopedText(document, context, `.//*[contains(concat(' ',normalize-space(@class),' '),' ${className} ')]`);
}

function scopedBody(document: Document, context: Node, pattern: string): string | null {
  const nodes = evaluateNodes(document, pattern, context);
  if (!nodes.length) return null;
  if (nodes.length === 1 && nodes[0] instanceof document.defaultView!.Element) return (nodes[0] as Element).outerHTML;
  const wrapper = document.createElement("div");
  for (const node of nodes) wrapper.append(node.cloneNode(true));
  return wrapper.innerHTML;
}

function hnewsAuthors(document: Document, hentry: Node): string[] {
  const vcard = firstNode(
    document,
    ".//*[contains(concat(' ',normalize-space(@class),' '),' vcard ') and (contains(concat(' ',normalize-space(@class),' '),' author ') or contains(concat(' ',normalize-space(@class),' '),' byline '))]",
    hentry,
  );
  if (!vcard) return [];
  const fns = evaluateNodes(document, ".//*[contains(concat(' ',normalize-space(@class),' '),' fn ')]", vcard)
    .map((node) => cleanText(node.textContent)).filter(Boolean) as string[];
  if (fns.length) return fns;
  const value = cleanText(vcard.textContent);
  return value ? [value] : [];
}

function removeNodes(document: Document, pattern: string): void {
  for (const node of evaluateNodes(document, pattern)) {
    if (node.nodeType === 2) (node as Attr).ownerElement?.removeAttribute((node as Attr).name);
    else node.parentNode?.removeChild(node);
  }
}

function removeAttributeNodes(document: Document, pattern: string): void {
  for (const node of evaluateNodes(document, pattern)) {
    if (node.nodeType === 2) (node as Attr).ownerElement?.removeAttribute((node as Attr).name);
  }
}

function findLinkedUrl(document: Document, patterns: string[], base: URL, conditions: Record<string, string> = {}): string | null {
  for (const pattern of patterns) {
    const condition = conditions[pattern];
    if (condition && evaluateNodes(document, condition).length === 0) continue;
    const result = evaluate(document, pattern);
    if (!result) continue;
    if (result.resultType === 2) return absoluteUrl(result.stringValue, base);
    const node = evaluateResultFirstNode(result);
    if (node instanceof document.defaultView!.Element) {
      return absoluteUrl(node.getAttribute("href") ?? node.getAttribute("src"), base);
    }
    if (node?.nodeType === 2) return absoluteUrl((node as Attr).value, base);
  }
  return null;
}

// Remove a leading h1-h6 whose text duplicates the title (mirrors ContentExtractor body handling).
function removeLeadingTitleHeading(root: Element, title: string | null): void {
  if (!title) return;
  let first = root.firstChild;
  while (first && first.nodeType !== 1) first = first.nextSibling;
  const doc = root.ownerDocument;
  if (first && first.nodeType === 1 && doc?.defaultView && first instanceof doc.defaultView.Element && /^h[1-6]$/i.test(first.tagName) && cleanText(first.textContent).toLowerCase() === title.toLowerCase()) {
    first.remove();
  }
}

function cleanupHtml(html: string, base: URL, options: ContentExtractorOptions, title: string | null = null, postStripAttributes: string[] = []): string {
  const dom = createDom(`<main id="wallaby-content">${html}</main>`, { url: base.toString(), virtualConsole: quietConsole });
  let root: Element = dom.window.document.querySelector("#wallaby-content")!;
  for (const pattern of postStripAttributes) removeAttributeNodes(dom.window.document, pattern);
  for (const element of root.querySelectorAll<HTMLElement>("[style], [srcdoc]")) {
    element.removeAttribute("style");
    element.removeAttribute("srcdoc");
  }

  // Give self-closing iframes some text so they survive serialization/sanitization.
  for (const frame of root.querySelectorAll("iframe")) {
    if (!frame.hasChildNodes()) frame.textContent = "[embedded content]";
  }

  // Unwrap redundant single-child container nesting: <div><div><p>…</p></div></div> → <p>…</p>
  while (root.children.length === 1 && ["div", "article", "section", "header", "footer"].includes(root.children[0].tagName.toLowerCase())) {
    root = root.children[0];
  }
  removeLeadingTitleHeading(root, title);
  // Remove empty <p> elements.
  for (const paragraph of [...root.querySelectorAll("p")]) {
    if (!paragraph.children.length && !cleanText(paragraph.textContent)) paragraph.remove();
  }

  if (options.rewriteRelativeUrls) {
    for (const element of root.querySelectorAll<HTMLElement>("a[href], img[src], source[src], video[src], audio[src], iframe[src], [poster]")) {
      for (const attribute of ["href", "src", "poster"] as const) {
        const value = element.getAttribute(attribute);
        if (!value) continue;
        if (value.startsWith("#")) continue; // keep in-page anchors intact
        const absolute = absoluteUrl(value, base);
        if (absolute) element.setAttribute(attribute, absolute);
        else element.removeAttribute(attribute);
      }
    }
    for (const element of root.querySelectorAll<HTMLElement>("[srcset]")) {
      const srcset = element
        .getAttribute("srcset")!
        .split(",")
        .map((candidate) => {
          const [value, descriptor] = candidate.trim().split(/\s+/, 2);
          const absolute = absoluteUrl(value, base);
          return absolute ? `${absolute}${descriptor ? ` ${descriptor}` : ""}` : "";
        })
        .filter(Boolean)
        .join(", ");
      if (srcset) element.setAttribute("srcset", srcset);
      else element.removeAttribute("srcset");
    }
  }
  if (options.imgNoReferrer) for (const image of root.querySelectorAll("img")) image.setAttribute("referrerpolicy", "no-referrer");
  // Readers fetch and decode an article's pictures and embeds as they near the screen, not all at once.
  for (const image of root.querySelectorAll("img")) {
    image.setAttribute("loading", "lazy");
    image.setAttribute("decoding", "async");
  }
  for (const frame of root.querySelectorAll("iframe")) frame.setAttribute("loading", "lazy");
  if (options.contentLinks === "footnotes" && !base.hostname.endsWith("wikipedia.org")) addFootnotes(root, dom.window.document);
  if (options.contentLinks === "remove") for (const link of root.querySelectorAll("a")) link.replaceWith(...link.childNodes);

  if (options.xssFilter === false) return root.innerHTML.trim();

  // A page's own ids and anchor names are kept apart from the reader's (as GitHub does), so an
  // article can't take over Wallaby's anchors (#annotation-…, #paragraph-…) or clobber its globals.
  for (const element of root.querySelectorAll("[id], a[name]")) {
    for (const attribute of ["id", "name"] as const) {
      const value = element.getAttribute(attribute);
      if (value && !value.startsWith("wallaby-") && !value.startsWith(USER_CONTENT)) element.setAttribute(attribute, `${USER_CONTENT}${value}`);
    }
  }
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
    const target = link.getAttribute("href")!.slice(1);
    if (target && !target.startsWith("wallaby-") && !target.startsWith(USER_CONTENT)) link.setAttribute("href", `#${USER_CONTENT}${target}`);
  }

  return sanitizeHtml(root.innerHTML, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(["img", "figure", "figcaption", "video", "audio", "source", "iframe", "mark"]),
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      "*": ["class", "id", "title", "lang", "dir", "data-paragraph"],
      a: ["href", "name", "target", "rel"],
      // Wallaby's own highlight marks, as the API serves them to app readers.
      mark: ["data-annotation-id", "data-color"],
      img: ["src", "srcset", "sizes", "alt", "width", "height", "loading", "decoding", "referrerpolicy"],
      source: ["src", "srcset", "type", "media"],
      video: ["src", "poster", "controls", "width", "height"],
      audio: ["src", "controls"],
      iframe: ["src", "width", "height", "title", "allowfullscreen", "loading", "sandbox", "referrerpolicy"],
      time: ["datetime"],
    },
    // Only the classes Wallaby styles article content with (and code languages): a page can't dress
    // itself in the app's own classes (dialogs, overlays) to fake part of the interface.
    allowedClasses: { "*": ["wallaby-*", "video-link", "transcript-*", "language-*"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowedIframeHostnames: ["www.youtube.com", "youtube.com", "player.vimeo.com"],
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer" }, true),
      // A video player runs its own scripts in its own origin, but can't open pop-ups, navigate the
      // reader or ask for devices; the page's own `sandbox` and `allow` are replaced.
      iframe: sanitizeHtml.simpleTransform("iframe", { sandbox: "allow-scripts allow-same-origin allow-presentation", referrerpolicy: "strict-origin-when-cross-origin" }, true),
    },
  }).trim();
}

const USER_CONTENT = "user-content-";

function addFootnotes(root: Element, document: Document): void {
  const destinations = new Map<string, number>();
  for (const link of [...root.querySelectorAll<HTMLAnchorElement>("a[href]")]) {
    const href = link.href;
    if (!/^https?:/i.test(href) || !cleanText(link.textContent)) continue;
    const number = destinations.get(href) ?? destinations.size + 1;
    destinations.set(href, number);
    const reference = document.createElement("sup");
    reference.className = "wallaby-footnote-ref";
    reference.innerHTML = `<a href="#wallaby-footnote-${number}" aria-label="Footnote ${number}">[${number}]</a>`;
    link.after(reference);
  }
  if (!destinations.size) return;
  const section = document.createElement("section");
  section.className = "wallaby-footnotes";
  section.setAttribute("aria-label", "Links");
  const list = document.createElement("ol");
  for (const [href, number] of destinations) {
    const item = document.createElement("li");
    item.id = `wallaby-footnote-${number}`;
    const link = document.createElement("a");
    link.href = href;
    link.textContent = href;
    item.append(link);
    list.append(item);
  }
  section.append(list);
  root.append(section);
}

function validateDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const timestamp = /^\d{9,13}$/.test(value) ? Number(value) * (value.length > 10 ? 1 : 1000) : Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString();
}

function cleanText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map(cleanText).filter(Boolean))];
}

function excerpt(value: string, length = 250): string {
  const text = cleanText(value);
  return text.length <= length ? text : `${text.slice(0, length).replace(/\s+\S*$/, "")} …`;
}
