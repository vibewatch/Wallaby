import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Why a config was retired, when, and what the check saw. */
export type Retirement = { reason: "domain" | "unreachable" | "parked"; checked: string; evidence: string };

const packageRoot = join(process.cwd(), "packages", "extractor-site-config");
export const configDirectory = join(packageRoot, "configs");
const retiredFile = join(packageRoot, "retired.json");
const sourceFile = join(packageRoot, "SOURCE.md");

/** Configs for sites that no longer exist, which are not shipped and which a refresh does not bring back. */
export async function readRetired(): Promise<Record<string, Retirement>> {
  return JSON.parse(await readFile(retiredFile, "utf8").catch(() => "{}")) as Record<string, Retirement>;
}

export async function writeRetired(retired: Record<string, Retirement>): Promise<void> {
  const ordered = Object.fromEntries(Object.entries(retired).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(retiredFile, `${JSON.stringify(ordered, null, 2)}\n`);
}

/** Keeps SOURCE.md's file counts, which the corpus test checks, in step with what ships. */
export async function updateSourceCounts(fields: Partial<{ commit: string; imported: string }> = {}): Promise<void> {
  const shipped = (await readdir(configDirectory)).filter((name) => name.endsWith(".txt")).length;
  const retired = Object.keys(await readRetired()).length;
  const count = (value: number) => value.toLocaleString("en-US");
  let source = (await readFile(sourceFile, "utf8"))
    .replace(/^- Files: .*$/m, retired
      ? `- Files: ${count(shipped)} \`.txt\` host configurations (${count(shipped + retired)} upstream, less ${count(retired)} retired because their sites no longer exist; see \`retired.json\`)`
      : `- Files: ${count(shipped)} \`.txt\` host configurations`);
  if (fields.commit) source = source.replace(/^- Commit: .*$/m, `- Commit: ${fields.commit}`);
  if (fields.imported) source = source.replace(/^- Imported: .*$/m, `- Imported: ${fields.imported}`);
  await writeFile(sourceFile, source);
}
