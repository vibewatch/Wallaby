/**
 * Mirrors the CC0 host rules from j0k3r/graby-site-config into
 * packages/extractor-site-config/configs and records the exact commit.
 *
 *   npm run site-configs:refresh                 # latest master
 *   npm run site-configs:refresh -- --ref=<sha>  # a specific commit
 *
 * Only the top-level `.txt` rule files are copied, byte for byte; nothing in
 * the fetched checkout is executed. Configs retired because their sites no
 * longer exist (`retired.json`, see `npm run site-configs:retire`) are not
 * copied back. Review the printed summary and the git diff, then run
 * `npm run test:site-configs` before committing.
 */
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readdir, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { parseCliArgs } from "./cli-args";
import { readRetired, updateSourceCounts, writeRetired } from "./site-config-retirement";

const execute = promisify(execFile);
const repository = "https://github.com/j0k3r/graby-site-config.git";
const destination = join(process.cwd(), "packages", "extractor-site-config", "configs");

async function main() {
  const args = parseCliArgs();
  const ref = args.options.get("ref") ?? "master";
  if (!/^[\w./-]{1,100}$/.test(ref)) throw new Error("--ref must be a branch, tag, or commit");

  const checkout = await mkdtemp(join(tmpdir(), "graby-site-config-"));
  try {
    const git = (...gitArgs: string[]) => execute("git", ["-C", checkout, ...gitArgs], { maxBuffer: 16 * 1024 * 1024 });
    await git("init", "--quiet");
    await git("fetch", "--quiet", "--depth", "1", repository, ref);
    await git("checkout", "--quiet", "FETCH_HEAD");
    const [commit, date, subject] = (await git("log", "-1", "--format=%h%x00%cs%x00%s")).stdout.trim().split("\0");

    const rules = async (directory: string) => new Set((await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".txt")).map((entry) => entry.name));
    const upstream = await rules(checkout);
    const current = await rules(destination);
    if (upstream.size < 1_000) throw new Error(`Upstream returned only ${upstream.size} rule files; refusing to replace the corpus`);

    // Upstream may delete a config Wallaby retired; then there is nothing left to keep out.
    const retired = await readRetired();
    const stillRetired = Object.fromEntries(Object.entries(retired).filter(([name]) => upstream.has(name)));
    const retiredUpstream = Object.keys(retired).filter((name) => !upstream.has(name)).sort();

    const added: string[] = [];
    const updated: string[] = [];
    for (const name of [...upstream].sort()) {
      if (name in stillRetired) continue;
      const incoming = await readFile(join(checkout, name));
      if (!current.has(name)) added.push(name);
      else if (!incoming.equals(await readFile(join(destination, name)))) updated.push(name);
      await copyFile(join(checkout, name), join(destination, name));
    }
    const removed = [...current].filter((name) => !upstream.has(name) || name in stillRetired).sort();
    for (const name of removed) await unlink(join(destination, name));

    await writeRetired(stillRetired);
    await updateSourceCounts({ commit: `\`${commit}\` (${date}, \`${subject.replaceAll("`", "'")}\`)`, imported: new Date().toISOString().slice(0, 10) });

    console.log(JSON.stringify({ commit, date, files: upstream.size, added, updated, removed, keptRetired: Object.keys(stillRetired).length, retiredUpstreamToo: retiredUpstream }, null, 2));
  } finally {
    await rm(checkout, { recursive: true, force: true });
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
