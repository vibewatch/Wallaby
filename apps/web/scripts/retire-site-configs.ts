/**
 * Finds site configs whose website no longer exists, and retires them.
 *
 *   npm run site-configs:retire                         # check every config, report what is gone
 *   npm run site-configs:retire -- --only=a.com,b.org   # check some configs
 *   npm run site-configs:retire -- --write              # also retire the sites confirmed gone
 *
 * A site is gone when, on three checks spaced `--interval` minutes apart
 * (default 10), every host its config applies to (the name and its www.
 * form) shows one of:
 *
 *   - `domain`: the name does not exist (NXDOMAIN, or no address records)
 *     on both the system resolver and 1.1.1.1;
 *   - `unreachable`: it resolves, but no web server answers over HTTPS or
 *     HTTP, or only a CDN reporting its origin down (Cloudflare 521–523);
 *   - `parked`: it answers with a domain-parking, for-sale, suspended-account,
 *     or default web-server page instead of a site.
 *
 * An unreachable site is kept if the Internet Archive captured its home page
 * working within the last year: some sites drop traffic from datacenter
 * addresses, which looks the same from here; if the archive cannot be asked,
 * the site is kept too. A home page too large to read counts as answering,
 * and configs that are not websites (global.txt, fingerprint.*) are never
 * checked. One page being gone never retires a site.
 *
 * `--write` deletes the configs of the sites confirmed gone and updates the
 * file count in SOURCE.md. `npm run site-configs:refresh` mirrors upstream as
 * it is, so run this again after a refresh.
 */
import { lookup, Resolver } from "node:dns/promises";
import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { HttpFetcher, looksLikeBotChallenge } from "@wallaby/extractor";

import { parseCliArgs } from "./cli-args";
import { workspacePath } from "../lib/workspace-path";

type Reason = "domain" | "unreachable" | "parked";
type HostCheck = { host: string; reason: Reason | null; evidence: string };

const packageRoot = workspacePath("packages", "extractor-site-config");
const configDirectory = join(packageRoot, "configs");

const publicResolver = new Resolver({ timeout: 5_000, tries: 2 });
publicResolver.setServers(["1.1.1.1", "1.0.0.1"]);

const fetcher = new HttpFetcher({
  maxRedirects: 10,
  maxResponseBytes: 2_000_000,
  requestTimeoutMs: 20_000,
  userAgent: "Mozilla/5.0 (compatible; Wallaby site-config check; +https://github.com/vibewatch/Wallaby)",
  transientRetries: 1,
});

const PARKING_HOSTS = /(^|\.)(sedo\.com|sedoparking\.com|hugedomains\.com|dan\.com|afternic\.com|bodis\.com|parkingcrew\.net|above\.com|undeveloped\.com|domainmarket\.com|buydomains\.com|squadhelp\.com|atom\.com|brandbucket\.com|sav\.com|parkingpage\.namecheap\.com|parklogic\.com|domainnamesales\.com|uniregistry\.com|epik\.com|perfectdomain\.com)$/i;
const PARKED_TEXT = [
  /\b(this|the) domain (name )?(.{1,80} )?(is|may be) for sale\b/i,
  /\bbuy this domain\b/i,
  /\bdomain (is )?parked\b/i,
  /\bparked (free|domain|by)\b/i,
  /\b(this|the) domain has (expired|been registered)\b/i,
  /\baccount (has been )?suspended\b/i,
  /\bwelcome to nginx!/i,
  /\bapache2? (ubuntu |debian )?default page\b/i,
  /\bit works!\s*$/i,
  /\bInternet Information Services\b.*\bWelcome\b/i,
  /\bfuture home of something quite cool\b/i,
];

/** The hosts a config applies to: its name, the name's www. form, and the hosts of its own test pages. */
async function hostsFor(config: string): Promise<string[]> {
  const name = config.replace(/\.txt$/, "").replace(/^\./, "");
  const hosts = new Set(name.startsWith("www.") ? [name] : [name, `www.${name}`]);
  for (const [, url] of (await readFile(join(configDirectory, config), "utf8")).matchAll(/^\s*test_url\s*:\s*(\S+)/gm)) {
    const host = URL.canParse(url) ? new URL(url).hostname.toLowerCase() : null;
    if (host && (host === name || host.endsWith(`.${name}`))) hosts.add(host);
  }
  return [...hosts];
}

async function dnsCheck(host: string): Promise<"resolves" | "missing" | "unknown"> {
  const system = await lookup(host, { all: true }).then((addresses) => (addresses.length ? "resolves" : "missing"), (error: NodeJS.ErrnoException) => (error.code === "ENOTFOUND" ? "missing" : "unknown"));
  if (system === "resolves") return "resolves";
  const answers = await Promise.allSettled([publicResolver.resolve4(host), publicResolver.resolve6(host)]);
  if (answers.some((answer) => answer.status === "fulfilled" && answer.value.length)) return "resolves";
  const codes = answers.map((answer) => (answer.status === "rejected" ? (answer.reason as NodeJS.ErrnoException).code : "ENODATA"));
  // Both resolvers agree the name, or any address for it, does not exist.
  return system === "missing" && codes.every((code) => code === "ENOTFOUND" || code === "ENODATA") ? "missing" : "unknown";
}

function visibleText(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
}

async function webCheck(host: string): Promise<{ reason: Reason | null; evidence: string }> {
  const failures: string[] = [];
  for (const scheme of ["https", "http"]) {
    try {
      const page = await fetcher.fetch(new URL(`${scheme}://${host}/`));
      const finalHost = new URL(page.url).hostname;
      if (PARKING_HOSTS.test(finalHost)) return { reason: "parked", evidence: `${scheme}://${host}/ redirects to ${finalHost}` };
      if ([521, 522, 523].includes(page.status)) { failures.push(`${scheme}: HTTP ${page.status} (origin down)`); continue; }
      const text = visibleText(page.body);
      // Only a small page is judged by its words, so an article that mentions a parked domain is not mistaken for one.
      if (page.mimeType?.includes("html") && text.length < 3_000 && !looksLikeBotChallenge(page.body, page.status)) {
        const marker = PARKED_TEXT.find((pattern) => pattern.test(text));
        if (marker) return { reason: "parked", evidence: `${scheme}://${host}/ shows "${(marker.exec(text)?.[0] ?? "").slice(0, 60)}"` };
      }
      return { reason: null, evidence: `${scheme}: HTTP ${page.status}` };
    } catch (error) {
      // A home page too large to read was still served: the site is there.
      if (error instanceof Error && error.message.includes("larger than the configured limit")) return { reason: null, evidence: `${scheme}: answered with a large page` };
      failures.push(`${scheme}: ${describe(error)}`);
    }
  }
  return { reason: "unreachable", evidence: failures.join("; ") };
}

function describe(error: unknown): string {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth += 1) {
    const { name, code, message, cause } = current as { name?: string; code?: string | number; message?: string; cause?: unknown };
    if (name === "TimeoutError") return "no response within 20 seconds";
    if (typeof code === "string") return code;
    if (!cause) return (message ?? "failed").slice(0, 80);
    current = cause;
  }
  return "failed";
}

async function checkHost(host: string): Promise<HostCheck> {
  const dns = await dnsCheck(host);
  if (dns === "missing") return { host, reason: "domain", evidence: `${host} does not resolve` };
  if (dns === "unknown") return { host, reason: null, evidence: `${host}: DNS inconclusive` };
  const web = await webCheck(host);
  return { host, reason: web.reason, evidence: `${host}: ${web.evidence}` };
}

/** Every host is gone; the site's reason is the strongest one any of them shows. */
async function checkConfig(config: string): Promise<{ config: string; reason: Reason | null; evidence: string }> {
  const checks = await Promise.all((await hostsFor(config)).map(checkHost));
  if (checks.some((check) => check.reason === null)) return { config, reason: null, evidence: checks.map((check) => check.evidence).join(" | ") };
  const reason = (["parked", "unreachable", "domain"] as const).find((candidate) => checks.some((check) => check.reason === candidate)) ?? "domain";
  return { config, reason, evidence: checks.map((check) => check.evidence).join(" | ") };
}

/**
 * The most recent capture of the site's home page that answered 200 in the last year, from the
 * Internet Archive's index; null when there is none, undefined when the index could not be asked.
 */
async function lastWorkingCapture(host: string, since: Date): Promise<Date | null | undefined> {
  const index = new URL("https://web.archive.org/cdx/search/cdx");
  index.search = new URLSearchParams({ url: `${host}/`, output: "json", fl: "timestamp", filter: "statuscode:200", from: since.toISOString().slice(0, 10).replaceAll("-", ""), limit: "-1" }).toString();
  try {
    const response = await fetcher.fetch(index);
    if (response.status !== 200) return undefined;
    const rows = JSON.parse(response.body || "[]") as string[][];
    const stamp = rows.length > 1 ? rows.at(-1)?.[0] : undefined;
    return stamp && /^\d{14}$/.test(stamp) ? new Date(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T00:00:00Z`) : null;
  } catch {
    return undefined;
  }
}

async function inPool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

async function main() {
  const args = parseCliArgs();
  const only = args.options.get("only") ? new Set(args.options.get("only")!.split(",").map((host) => host.trim().replace(/^\./, ""))) : null;
  const intervalMs = Number(args.options.get("interval") ?? 10) * 60_000;
  const rounds = Number(args.options.get("rounds") ?? 3);

  let candidates = (await readdir(configDirectory))
    // global.txt and fingerprint.* configs are not websites: they hold defaults and platform rules.
    .filter((name) => name.endsWith(".txt") && name !== "global.txt" && !name.startsWith("fingerprint."))
    .filter((name) => !only || only.has(name.replace(/\.txt$/, "").replace(/^\./, "")))
    .sort();
  const total = candidates.length;
  let latest = new Map<string, { reason: Reason; evidence: string }>();
  for (let round = 1; round <= rounds && candidates.length; round += 1) {
    if (round > 1) {
      process.stderr.write(`waiting ${intervalMs / 60_000} minutes before check ${round} of ${candidates.length} candidates\n`);
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    const results = await inPool(candidates, 16, checkConfig);
    latest = new Map(results.filter((result) => result.reason).map((result) => [result.config, { reason: result.reason!, evidence: result.evidence }]));
    candidates = candidates.filter((name) => latest.has(name));
    process.stderr.write(`check ${round}: ${candidates.length} of ${total} look gone\n`);
  }

  // A site that drops datacenter traffic looks unreachable from here; the archive may have seen it working
  // recently. It is retired only when the archive answers that it has not, and kept when it cannot be asked.
  const since = new Date(Date.now() - 365 * 86_400_000);
  const kept: Record<string, string> = {};
  for (const name of candidates.filter((name) => latest.get(name)!.reason === "unreachable")) {
    const captures = await inPool(await hostsFor(name), 1, async (host) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      return lastWorkingCapture(host, since);
    });
    const recent = captures.filter((date): date is Date => date instanceof Date).sort((a, b) => b.getTime() - a.getTime())[0];
    if (recent || captures.includes(undefined)) {
      kept[name] = recent ? `archived working on ${recent.toISOString().slice(0, 10)}` : "the archive's index could not be asked";
      latest.delete(name);
    } else {
      latest.get(name)!.evidence += " | not archived working in the last year";
    }
  }
  const gone = [...latest.entries()].sort(([a], [b]) => a.localeCompare(b));

  const checked = new Date().toISOString().slice(0, 10);
  const report = { checked, configs: total, gone: gone.length, keptAsReachableElsewhere: kept, sites: Object.fromEntries(gone) };
  await writeFile(join(process.cwd(), ".tmp", "site-configs-retire.json"), JSON.stringify(report, null, 2));

  if (args.flags.has("write") && gone.length) {
    for (const [name] of gone) await unlink(join(configDirectory, name));
    // SOURCE.md's file count, which the corpus test checks, follows what ships.
    const shipped = (await readdir(configDirectory)).filter((name) => name.endsWith(".txt")).length;
    const sourceFile = join(packageRoot, "SOURCE.md");
    await writeFile(sourceFile, (await readFile(sourceFile, "utf8")).replace(/^- Files: .*$/m, `- Files: ${shipped.toLocaleString("en-US")} \`.txt\` host configurations`));
  }
  const byReason = gone.reduce<Record<string, number>>((counts, [, { reason }]) => ({ ...counts, [reason]: (counts[reason] ?? 0) + 1 }), {});
  console.log(JSON.stringify({ checked: total, gone: gone.length, byReason, keptAsReachableElsewhere: Object.keys(kept).length, written: args.flags.has("write"), report: ".tmp/site-configs-retire.json" }));
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
