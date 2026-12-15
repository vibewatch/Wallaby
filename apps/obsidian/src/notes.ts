/** Marks the part of a note the plugin writes; everything outside it is the reader's. */
const regionStart = "%% wallaby:begin %%";
const regionEnd = "%% wallaby:end %%";

/** A Markdown file split into its YAML front matter (without the `---` lines) and the rest. */
export function splitFrontMatter(text: string): { frontMatter: string | null; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { frontMatter: null, body: text };
  return { frontMatter: match[1]!, body: text.slice(match[0].length) };
}

/** Top-level YAML properties as `[key, lines]`, a property's indented or list lines kept with it. */
function properties(frontMatter: string): [string | null, string[]][] {
  const blocks: [string | null, string[]][] = [];
  for (const line of frontMatter.split(/\r?\n/)) {
    const key = /^([^\s#:][^:]*):(?:\s|$)/.exec(line)?.[1]?.trim() ?? null;
    if (key !== null || !blocks.length) blocks.push([key, [line]]);
    else blocks.at(-1)![1].push(line);
  }
  return blocks;
}

/**
 * The reader's front matter with Wallaby's properties brought up to date: a property the export
 * writes replaces the reader's one of that name in place, new ones are added at the end, and the
 * reader's own properties are left alone.
 */
export function mergeFrontMatter(mine: string | null, wallaby: string | null): string | null {
  if (wallaby === null) return mine;
  if (mine === null || !mine.trim()) return wallaby;
  const theirs = new Map(properties(wallaby).filter(([key]) => key !== null) as [string, string[]][]);
  const merged = properties(mine).map(([key, lines]) => {
    if (key === null || !theirs.has(key)) return lines;
    const replacement = theirs.get(key)!;
    theirs.delete(key);
    return replacement;
  });
  return [...merged, ...theirs.values()].flat().join("\n");
}

function region(body: string): string {
  const content = body.trim();
  return `${regionStart}\n${content ? `${content}\n` : ""}${regionEnd}`;
}

/** The property naming the article a note belongs to, so a sync finds the note again wherever it is. */
const entryProperty = "wallaby-id";

/** The article a note belongs to, from its `wallaby-id` property; `null` for other notes. */
export function noteEntryId(text: string): string | null {
  const { frontMatter } = splitFrontMatter(text);
  const value = frontMatter === null ? undefined : properties(frontMatter).find(([key]) => key === entryProperty)?.[1][0]?.slice(entryProperty.length + 1).trim();
  if (!value) return null;
  try {
    return value.startsWith('"') ? String(JSON.parse(value)) : value.replace(/^'(.*)'$/, "$1");
  } catch {
    return null;
  }
}

/**
 * The note for an article: the export (`export.md`) inside the managed region, merged into the
 * note as the reader left it, with the article's id among its properties. Without the markers
 * (removed by hand) the region is added at the end.
 */
export function noteContent(existing: string | null, exported: string, entryId: string): string {
  const fresh = splitFrontMatter(exported);
  fresh.frontMatter = mergeFrontMatter(fresh.frontMatter, `${entryProperty}: ${JSON.stringify(entryId)}`);
  const block = region(fresh.body);
  if (existing === null) return `${fresh.frontMatter !== null ? `---\n${fresh.frontMatter}\n---\n\n` : ""}${block}\n`;
  const current = splitFrontMatter(existing);
  const start = current.body.indexOf(regionStart);
  const end = start < 0 ? -1 : current.body.indexOf(regionEnd, start);
  const body = end < 0
    ? `${current.body.replace(/\s*$/, "")}${current.body.trim() ? "\n\n" : ""}${block}\n`
    : `${current.body.slice(0, start)}${block}${current.body.slice(end + regionEnd.length)}`;
  const frontMatter = mergeFrontMatter(current.frontMatter, fresh.frontMatter);
  return `${frontMatter !== null ? `---\n${frontMatter}\n---\n${current.frontMatter !== null ? "" : "\n"}` : ""}${body}`;
}

/** Names Windows keeps for devices, alone or before an extension (`nul.txt`); a file can't have them. */
const reservedName = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\.|$)/i;
/** File names are limited to 255 bytes; this leaves room for a ` 2` suffix and `.md`. */
const nameBytes = 200;

/**
 * A file name for an article title that every system accepts and Obsidian can link to. Windows
 * drops trailing dots and spaces, so they go too, else the note would be written under another name.
 */
export function noteName(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+/, "");
  const name = withinBytes(cleaned, nameBytes).replace(/[.\s]+$/, "").replace(reservedName, "$1_");
  return name || "Untitled";
}

/** The longest start of `text` within `limit` bytes of UTF-8, cut between characters as people see them. */
function withinBytes(text: string, limit: number): string {
  const encoder = new TextEncoder();
  let kept = "";
  let used = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    used += encoder.encode(segment).length;
    if (used > limit) break;
    kept += segment;
  }
  return kept;
}
