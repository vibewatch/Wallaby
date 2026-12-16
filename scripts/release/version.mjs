#!/usr/bin/env node
// Versions a release: the title of the pull request merged into main decides the next version, which
// is then written everywhere a version is kept, with a CHANGELOG section. See docs/development/releases.md.
//
//   node scripts/release/version.mjs next --title "feat: …"      prints the next version (x.y.z)
//   node scripts/release/version.mjs apply 1.2.3 --title "…" --pr 42 --range v1.2.2..HEAD
//   node scripts/release/version.mjs check-title "feat: …"       fails unless the title can version a release
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

export const TYPES = ["feat", "fix", "perf", "refactor", "docs", "test", "build", "ci", "chore", "style", "revert"];
const TITLE = new RegExp(`^(${TYPES.join("|")})(\\([\\w./-]+\\))?(!)?: \\S`);

/** The title's type and whether it breaks compatibility, or null when it doesn't follow `type(scope)!: summary`. */
export function parseTitle(title) {
  const match = TITLE.exec(title.trim());
  return match ? { type: match[1], breaking: Boolean(match[3]) } : null;
}

/** feat → minor, `!` or a BREAKING CHANGE note → major, anything else → patch. */
export function bumpOf(title, body = "") {
  const parsed = parseTitle(title);
  if (!parsed) throw new Error(`"${title}" is not a release title: use type(scope)!: summary, with type one of ${TYPES.join(", ")}`);
  if (parsed.breaking || /^BREAKING[ -]CHANGE:/m.test(body)) return "major";
  return parsed.type === "feat" ? "minor" : "patch";
}

export function nextVersion(current, bump) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!match) throw new Error(`Not a version: ${current}`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** The build number apps get: 1.2.3 → 10203, which keeps growing while minor and patch stay below 100. */
export function versionCode(version) {
  const [major, minor, patch] = version.split(".").map(Number);
  if (minor > 99 || patch > 99) throw new Error(`${version}: minor and patch must stay below 100 for the build number`);
  return major * 10000 + minor * 100 + patch;
}

const PACKAGES = ["", "apps/web", "apps/extension", "apps/obsidian", "packages/shared", "packages/extractor"];

function replaceOnce(path, pattern, replacement) {
  const file = join(root, path);
  const text = readFileSync(file, "utf8");
  if (!pattern.test(text)) throw new Error(`No version found in ${path}`);
  writeFileSync(file, text.replace(pattern, replacement));
}

/** Writes [version] into every manifest that carries Wallaby's version. */
export function applyVersion(version) {
  for (const dir of PACKAGES) replaceOnce(join(dir, "package.json"), /("version":\s*)"[^"]+"/, `$1"${version}"`);
  const lockPath = join(root, "package-lock.json");
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  lock.version = version;
  for (const dir of PACKAGES) {
    if (!lock.packages[dir]) throw new Error(`package-lock.json has no entry for "${dir}"`);
    lock.packages[dir].version = version;
  }
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  replaceOnce("apps/extension/manifest.ts", /(\bversion:\s*)"[^"]+"/, `$1"${version}"`);
  replaceOnce("apps/obsidian/manifest.json", /("version":\s*)"[^"]+"/, `$1"${version}"`);
  replaceOnce("apps/mobile/ios/project.yml", /(MARKETING_VERSION:\s*)"[^"]+"/, `$1"${version}"`);
  replaceOnce("apps/mobile/ios/project.yml", /(CURRENT_PROJECT_VERSION:\s*)"[^"]+"/, `$1"${versionCode(version)}"`);
}

/** The CHANGELOG section of a release: the pull request that made it, then each change it brought. */
export function changelogSection({ version, date, title, pr, commits }) {
  const heading = `## v${version} (${date})`;
  const lead = pr ? `${title} (#${pr})` : title;
  const items = commits.filter((subject) => !/^Merge (pull request|branch) /.test(subject) && !/^chore\(release\):/.test(subject));
  return [heading, "", lead, "", ...items.map((subject) => `- ${subject}`), ""].join("\n").replace(/\n{3,}/g, "\n\n");
}

export function prependChangelog(existing, section) {
  const head = "# Changelog\n\n";
  const rest = existing.startsWith(head) ? existing.slice(head.length) : existing;
  return `${head}${section}\n${rest}`.replace(/\n+$/, "\n");
}

function option(args, name) {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}

function currentVersion() {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
}

function main(args) {
  const [command, ...rest] = args;
  if (command === "check-title") {
    bumpOf(rest.join(" "));
    return;
  }
  if (command === "next") {
    const title = option(rest, "title") ?? "";
    console.log(nextVersion(currentVersion(), bumpOf(title, option(rest, "body") ?? "")));
    return;
  }
  if (command === "apply") {
    const version = rest[0];
    const title = option(rest, "title") ?? "Release";
    const range = option(rest, "range");
    const subjects = execFileSync("git", ["log", "--no-merges", "--format=%s", ...(range ? [range] : ["-n", "50"])], { cwd: root, encoding: "utf8" })
      .split("\n").filter(Boolean);
    applyVersion(version);
    const path = join(root, "CHANGELOG.md");
    const section = changelogSection({ version, date: new Date().toISOString().slice(0, 10), title, pr: option(rest, "pr"), commits: subjects });
    writeFileSync(path, prependChangelog(existsSync(path) ? readFileSync(path, "utf8") : "", section));
    return;
  }
  throw new Error("Usage: version.mjs next|apply|check-title …");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exit(1); }
}
