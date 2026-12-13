import { readFileSync } from "node:fs";

import { JSDOM } from "jsdom";

import { normalizeXPath, parseSiteConfig } from "@wallaby/extractor";
import { loadSiteConfigDirectory } from "@wallaby/extractor/node";
import { workspacePath } from "../lib/workspace-path";

const directory = workspacePath("packages", "extractor-site-config", "configs");
const sources = loadSiteConfigDirectory(directory);
const names = Object.keys(sources);

// The snapshot records its own size, so a refresh and this check cannot drift apart.
const recorded = /^- Files: ([\d,]+) /m.exec(readFileSync(workspacePath("packages", "extractor-site-config", "SOURCE.md"), "utf8"))?.[1];
if (!recorded) throw new Error("SOURCE.md does not record the snapshot's file count");
if (names.length !== Number(recorded.replaceAll(",", ""))) throw new Error(`SOURCE.md records ${recorded} site configs, found ${names.length}`);
for (const required of ["global.txt", ".wikipedia.org.txt", ".wordpress.com.txt", "medium.com.txt"]) {
  if (!(required in sources)) throw new Error(`Required site config is missing: ${required}`);
}

const xpathFields = ["title", "body", "author", "date", "strip", "native_ad_clue", "single_page_link", "next_page_link", "post_strip_attr", "dissolve"] as const;
// Upstream expressions that are invalid XPath 1.0 in any engine, graby's included. Extraction skips them
// safely; anything else that fails to evaluate is an engine defect.
const knownIssues = JSON.parse(readFileSync(workspacePath("packages", "extractor-site-config", "known-issues.json"), "utf8")) as { invalidXPath: Record<string, string> };
const knownInvalidXPath = new Set(Object.keys(knownIssues.invalidXPath));

const document = new JSDOM("<html><body><article><h1>t</h1><p>p</p></article></body></html>").window.document;
const anyType = document.defaultView!.XPathResult.ANY_TYPE;

let titleRules = 0;
let bodyRules = 0;
let stripRules = 0;
let loginConfigs = 0;
let xpathTotal = 0;
const unevaluable: string[] = [];
for (const [name, source] of Object.entries(sources)) {
  const config = parseSiteConfig(source);
  titleRules += config.title.length;
  bodyRules += config.body.length;
  stripRules += config.strip.length + config.strip_id_or_class.length;
  loginConfigs += Number(config.requires_login);
  if (!name.endsWith(".txt")) throw new Error(`Unexpected site config filename: ${name}`);
  if (config.find_string.length !== config.replace_string.length) {
    throw new Error(`find_string/replace_string mismatch in ${name}`);
  }
  const expressions = [
    ...xpathFields.flatMap((field) => config[field].map((expression) => [field, expression] as const)),
    ...config.move_into.flatMap(({ target, source }) => [...(target === "body" ? [] : [["move_into", target] as const]), ["move_into", source] as const]),
  ];
  for (const [field, expression] of expressions) {
    xpathTotal += 1;
    try {
      document.evaluate(normalizeXPath(expression), document, null, anyType, null);
    } catch {
      unevaluable.push(`${name} [${field}] ${expression}`);
    }
  }
}

if (bodyRules < 1_800 || titleRules < 800 || stripRules < 8_000 || loginConfigs < 40) {
  throw new Error(`Site-config semantic coverage is unexpectedly low: ${JSON.stringify({ titleRules, bodyRules, stripRules, loginConfigs })}`);
}

const unexpected = unevaluable.filter((entry) => !knownInvalidXPath.has(entry));
if (unexpected.length) throw new Error(`XPath expressions the engine cannot evaluate:\n${unexpected.join("\n")}`);

console.log(JSON.stringify({ configs: names.length, titleRules, bodyRules, stripRules, loginConfigs, xpathTotal, unevaluableXPath: unevaluable.length }));
