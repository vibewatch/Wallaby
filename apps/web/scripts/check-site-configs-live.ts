/**
 * Checks the site configs against the live web: every `test_contains` phrase
 * an upstream config pairs with a `test_url` must appear in what Wallaby
 * extracts from that page. Network-dependent and slow, so it is an operator
 * check, not part of CI:
 *
 *   npm run site-configs:live                     # every paired config
 *   npm run site-configs:live -- --only=github.com,lemonde.fr
 *   npm run site-configs:live -- --all            # every config's first test_url
 *
 * With --all, a config whose page has no test phrase passes when an article
 * is isolated with at least 200 characters of text.
 *
 * Results are bucketed so a dead or blocking site is not mistaken for an
 * extraction defect: `passed`, `missing` (fetched, but the phrase is absent),
 * and `unreachable` (the page could not be fetched). A pass read from the
 * Internet Archive, because the site refused or no longer had the page, is
 * counted separately as `archived`; set WALLABY_ARCHIVE_FALLBACK=false to
 * test the live sites alone.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { getExtractor } from "../lib/extractor";
import { parseCliArgs } from "./cli-args";
import { workspacePath } from "../lib/workspace-path";

type Case = { config: string; url: string; phrase: string | null };
type Outcome = Case & { result: "passed" | "missing" | "unreachable"; detail?: string; archived?: boolean };

const directory = workspacePath("packages", "extractor-site-config", "configs");
const normalize = (value: string) => value.replace(/&nbsp;| /g, " ").replace(/\s+/g, " ").trim().toLowerCase();
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

async function cases(only: Set<string> | null, all: boolean): Promise<Case[]> {
  const found: Case[] = [];
  for (const name of (await readdir(directory)).filter((file) => file.endsWith(".txt")).sort()) {
    if (only && !only.has(name.replace(/\.txt$/, "").replace(/^\./, ""))) continue;
    let url: string | null = null;
    let first: string | null = null;
    let paired = false;
    for (const line of (await readFile(join(directory, name), "utf8")).split(/\r?\n/)) {
      const [, directive, value] = /^\s*(test_url|test_contains)\s*:\s*(.+?)\s*$/.exec(line) ?? [];
      if (directive === "test_url") { url = value; first ??= value; }
      else if (directive === "test_contains" && url) { found.push({ config: name, url, phrase: value }); paired = true; }
    }
    if (all && !paired && first && /^https?:\/\//i.test(first)) found.push({ config: name, url: first, phrase: null });
  }
  return found;
}

async function check(item: Case): Promise<Outcome> {
  try {
    const content = await Promise.race([
      getExtractor().fetchContent(item.url),
      // A dead origin (a timed-out request and its retry) followed by the archive lookup can take over a minute.
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out after 90s")), 90_000)),
    ]);
    if (content.status >= 400) return { ...item, result: "unreachable", detail: `HTTP ${content.status}` };
    const archived = content.archive ? { archived: true, detail: `archived ${content.archive.capturedAt?.slice(0, 10) ?? "copy"}` } : {};
    // A phrase may be the byline or sit in markup (an image file name), not only in the visible text.
    if (item.phrase === null) {
      const length = normalize(text(content.html)).length;
      return !content.isNotParsed && length >= 200 ? { ...item, result: "passed", ...archived } : { ...item, result: "missing", detail: content.isNotParsed ? "no article isolated" : `only ${length} characters`, ...(content.archive ? { archived: true } : {}) };
    }
    const extracted = normalize(`${content.title ?? ""} ${content.authors.join(" ")} ${text(content.html)} ${content.html}`);
    return extracted.includes(normalize(text(item.phrase))) ? { ...item, result: "passed", ...archived } : { ...item, result: "missing", detail: content.isNotParsed ? "no article isolated" : "phrase absent", ...(content.archive ? { archived: true } : {}) };
  } catch (error) {
    return { ...item, result: "unreachable", detail: error instanceof Error ? error.message.slice(0, 160) : "failed" };
  }
}

async function main() {
  const args = parseCliArgs();
  const only = args.options.get("only") ? new Set(args.options.get("only")!.split(",").map((host) => host.trim())) : null;
  const all = args.flags.has("all");
  const reportName = basename(args.options.get("report") ?? "site-configs-live.json");
  const queue = await cases(only, all);
  const outcomes: Outcome[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: all ? 12 : 6 }, async () => {
    while (next < queue.length) {
      const item = queue[next++];
      const outcome = await check(item);
      outcomes.push(outcome);
      process.stderr.write(`${outcome.result.padEnd(11)} ${item.config}${outcome.detail ? ` (${outcome.detail})` : ""}\n`);
    }
  }));
  const count = (result: Outcome["result"]) => outcomes.filter((outcome) => outcome.result === result).length;
  const archived = outcomes.filter((outcome) => outcome.result === "passed" && outcome.archived).length;
  const report = { cases: outcomes.length, passed: count("passed"), archived, missing: count("missing"), unreachable: count("unreachable"), outcomes: outcomes.sort((a, b) => a.config.localeCompare(b.config)) };
  await writeFile(join(process.cwd(), ".tmp", reportName), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ cases: report.cases, passed: report.passed, archived: report.archived, missing: report.missing, unreachable: report.unreachable, report: `.tmp/${reportName}` }));
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
