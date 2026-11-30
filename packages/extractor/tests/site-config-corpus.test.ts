import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { normalizeXPath, parseSiteConfig, ContentExtractor, SiteConfig } from "../src";
import { createDom } from "../src/dom";
import { loadSiteConfigDirectory } from "../src/node";

// Validates the ENTIRE shipped corpus, not just its counts:
//  - every config parses without throwing
//  - structural invariants hold (find/replace pairing, header keys, wrap tags)
//  - every directive any config uses is implemented or deliberately not applicable
//  - every XPath expression evaluates in the XPath engine the extractor uses at
//    runtime, except the upstream expressions recorded as invalid XPath 1.0.

const XPATH_FIELDS = [
  "title",
  "body",
  "author",
  "date",
  "strip",
  "native_ad_clue",
  "single_page_link",
  "next_page_link",
  "post_strip_attr",
  "dissolve",
] as const;

const packageRoot = join(process.cwd(), "packages", "extractor-site-config");
const retired = JSON.parse(readFileSync(join(packageRoot, "retired.json"), "utf8")) as Record<string, { reason: string; checked: string; evidence: string }>;
const knownIssues = JSON.parse(readFileSync(join(packageRoot, "known-issues.json"), "utf8")) as {
  invalidXPath: Record<string, string>;
  misspelledDirectives: Record<string, string>;
};

/** Every directive the engine reads, as written in configs (`name` or `name(argument)`). */
const IMPLEMENTED = new Set([
  "title", "body", "author", "date", "strip", "strip_attr", "strip_id_or_class", "strip_image_src", "post_strip_attr",
  "native_ad_clue", "http_header", "tidy", "prune", "autodetect_on_failure", "parser", "src_lazy_load_attr",
  "single_page_link", "next_page_link", "if_page_contains", "find_string", "replace_string", "wrap_in", "skip_json_ld",
  "requires_login", "login_uri", "login_username_field", "login_password_field", "login_extra_fields", "not_logged_in_xpath",
  "dissolve", "move_into", "convert_double_br_tags", "skip_id_or_class", "test_url",
]);

/**
 * Directives configs use that change nothing in Wallaby, each for a stated reason. graby, the engine these
 * rules are maintained against, ignores all of them; most come from the Full-Text RSS format it forked.
 */
const NOT_APPLICABLE: Record<string, string> = {
  test_contains: "test metadata for checking a config, not an extraction rule",
  insert_detected_image: "every use is `no`, and Wallaby never inserts the detected image into the article",
  strip_comments: "every use is `no`; comments never reach the reader because saved HTML is sanitized",
  footnotes: "a Full-Text RSS presentation preference; Wallaby's link handling is an instance-wide option",
  autodetect_next_page: "Full-Text RSS heuristic paging; Wallaby follows next_page_link rules, as graby does",
  single_page_link_in_feed: "applies only to Full-Text RSS feed processing",
  https: "not a directive: a bare URL line, parsed as `https: //…` and ignored",
};

let corpus: Record<string, string>;
let configs: Map<string, SiteConfig>;

beforeAll(() => {
  corpus = loadSiteConfigDirectory(join(process.cwd(), "packages", "extractor-site-config", "configs"));
  configs = new Map(Object.entries(corpus).map(([name, source]) => [name, parseSiteConfig(source)]));
});

describe("site-config corpus validity", () => {
  it("ships the upstream corpus, less the configs for sites that no longer exist, with required anchors present", () => {
    const filesLine = /^- Files: ([\d,]+) .*$/m.exec(readFileSync(join(packageRoot, "SOURCE.md"), "utf8"));
    const count = (value: string | undefined) => Number(value?.replaceAll(",", ""));
    expect(Object.keys(corpus)).toHaveLength(count(filesLine?.[1]));
    const upstream = /\(([\d,]+) upstream, less ([\d,]+) retired/.exec(filesLine?.[0] ?? "");
    const retiredNames = Object.keys(retired);
    if (retiredNames.length) {
      expect(count(upstream?.[2])).toBe(retiredNames.length);
      expect(count(upstream?.[1])).toBe(Object.keys(corpus).length + retiredNames.length);
    }
    for (const required of ["global.txt", ".wikipedia.org.txt", ".wordpress.com.txt", "medium.com.txt"]) {
      expect(corpus).toHaveProperty(required);
    }
  });

  it("records why each retired config's site is gone, and ships none of them", () => {
    for (const [name, retirement] of Object.entries(retired)) {
      expect(corpus, name).not.toHaveProperty(name);
      expect(["domain", "unreachable", "parked"], name).toContain(retirement.reason);
      expect(retirement.checked, name).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(retirement.evidence.length, name).toBeGreaterThan(10);
    }
    expect(retired).not.toHaveProperty("global.txt");
  });

  it("every config parses to a SiteConfig without throwing", () => {
    for (const [name, source] of Object.entries(corpus)) {
      expect(() => parseSiteConfig(source), name).not.toThrow();
    }
  });

  it("find_string and replace_string stay paired in every config", () => {
    for (const [name, config] of configs) {
      expect(config.find_string.length, name).toBe(config.replace_string.length);
    }
  });

  it("http_header keys are lowercase tokens and wrap_in tags are allowed", () => {
    for (const [name, config] of configs) {
      for (const key of Object.keys(config.http_header)) {
        expect(key, `${name}: header ${key}`).toMatch(/^[a-z0-9-]+$/);
      }
      for (const tag of Object.keys(config.wrap_in)) {
        expect(["blockquote", "p", "div"], `${name}: wrap_in(${tag})`).toContain(tag);
      }
    }
  });

  it("uses only directives the engine implements or deliberately treats as not applicable", () => {
    const unknown = new Map<string, string[]>();
    for (const [name, source] of Object.entries(corpus)) {
      for (const line of source.split(/\r?\n/)) {
        const directive = /^\s*([A-Za-z_][\w]*)\s*(?:\([^)]*\))?\s*:/.exec(line)?.[1];
        if (!directive || line.trim().startsWith("#")) continue;
        if (IMPLEMENTED.has(directive) || directive in NOT_APPLICABLE || directive in knownIssues.misspelledDirectives) continue;
        unknown.set(directive, [...(unknown.get(directive) ?? []), name]);
      }
    }
    expect(Object.fromEntries(unknown), "Implement these directives or document why they do not apply").toEqual({});
  });

  it("XPath expressions are evaluable except recorded invalid upstream XPath", () => {
    const document = createDom("<html><body><article><h1>t</h1><p>p</p></article></body></html>").window.document;
    const anyType = document.defaultView!.XPathResult.ANY_TYPE;

    let total = 0;
    const unevaluable: string[] = [];
    for (const [name, config] of configs) {
      const expressions = [
        ...XPATH_FIELDS.flatMap((field) => config[field].map((expression) => [field, expression] as const)),
        ...config.move_into.flatMap(({ target, source }) => [...(target === "body" ? [] : [["move_into", target] as const]), ["move_into", source] as const]),
      ];
      for (const [field, expression] of expressions) {
        total += 1;
        try {
          document.evaluate(normalizeXPath(expression), document, null, anyType, null);
        } catch {
          unevaluable.push(`${name} [${field}] ${expression}`);
        }
      }
    }

    // Sanity: the corpus really does carry thousands of XPath rules.
    expect(total).toBeGreaterThan(8_000);
    // Exactly the recorded set: a new failure is an engine gap, a missing one means upstream fixed it.
    expect(unevaluable.sort()).toEqual(Object.keys(knownIssues.invalidXPath).sort());
  });

  it("extraction tolerates a malformed XPath rule instead of crashing", () => {
    // Mirrors the real upstream typo in ruhlman.com.txt (`///span`). A broken
    // author/title rule must be skipped, not throw, and body must still extract.
    const config = parseSiteConfig("author: ///span[@class='author']\nbody: //article\nautodetect_on_failure: no");
    const html = `<html><body><article><p>${"Readable body content that must survive a broken author rule. ".repeat(6)}</p></article></body></html>`;

    const extractor = new ContentExtractor();
    const result = extractor.process(html, new URL("https://example.com/story"), config, {
      contentLinks: "preserve",
      rewriteRelativeUrls: true,
      imgNoReferrer: true,
    });

    expect(result.isSuccess).toBe(true);
    expect(result.html).toContain("Readable body content");
    expect(result.authors).toEqual([]);
  });
});
