/**
 * Highlights as Markdown files for note-taking apps such as Obsidian: one file per article, with
 * YAML front matter and the highlights as block quotes. Users may edit the template; it is plain
 * text with `{{placeholder}}`s and one `{{#highlights}}…{{/highlights}}` section, substituted
 * without evaluating anything. Every value is escaped for where it lands: YAML in the front
 * matter, Markdown in the body, and percent-encoding in link targets.
 */

export type MarkdownEntry = {
  id: string;
  title: string;
  url: string;
  domain: string | null;
  authors: string[];
  tags: string[];
  savedAt: Date;
  publishedAt: Date | null;
};

export type MarkdownHighlight = { id: string; quote: string; note: string; color: string; createdAt: Date };

export const maximumTemplateLength = 20_000;

export const defaultAnnotationTemplate = `---
title: {{title}}
url: {{url}}
author: {{author}}
tags: {{tags}}
saved: {{saved}}
wallaby: {{wallaby_url}}
---

# {{title}}

{{#highlights}}
> {{quote}}

{{note}}

[Open in Wallaby]({{link}})

{{/highlights}}
`;

type Kind = "text" | "list" | "date" | "url" | "number";

const entryFields = {
  title: "text", url: "url", domain: "text", author: "text", tags: "list", saved: "date", published: "date",
  wallaby_url: "url", highlight_count: "number",
} as const satisfies Record<string, Kind>;

const highlightFields = { quote: "text", note: "text", color: "text", created: "date", link: "url" } as const satisfies Record<string, Kind>;

/** The placeholders a template may use, for the settings page. */
export const templatePlaceholders = { entry: Object.keys(entryFields), highlight: Object.keys(highlightFields) };

type Value = { kind: Kind; value: string | string[] };

const placeholder = /\{\{\s*([a-z_]+)\s*\}\}/g;
const sectionStart = /\{\{\s*#highlights\s*\}\}/;
const sectionEnd = /\{\{\s*\/highlights\s*\}\}/;

/** Problems that would make a template render wrongly; empty when it is usable. */
export function templateProblems(template: string): string[] {
  const problems: string[] = [];
  if (template.length > maximumTemplateLength) problems.push(`The template is limited to ${maximumTemplateLength.toLocaleString("en")} characters`);
  const { frontMatter, body } = splitFrontMatter(template);
  const starts = body.match(new RegExp(sectionStart, "g"))?.length ?? 0;
  const ends = body.match(new RegExp(sectionEnd, "g"))?.length ?? 0;
  if (starts !== 1 || ends !== 1 || body.search(sectionStart) > body.search(sectionEnd)) {
    problems.push("Use exactly one {{#highlights}} … {{/highlights}} section, after the front matter");
  }
  const section = starts === 1 && ends === 1 ? body.slice(body.search(sectionStart), body.search(sectionEnd)) : "";
  const outside = frontMatter + body.replace(section, "");
  for (const [, name] of section.matchAll(placeholder)) {
    if (!(name in highlightFields) && !(name in entryFields)) problems.push(`Unknown placeholder {{${name}}}`);
  }
  for (const [, name] of outside.matchAll(placeholder)) {
    if (name in highlightFields) problems.push(`{{${name}}} can only be used inside the highlights section`);
    else if (!(name in entryFields)) problems.push(`Unknown placeholder {{${name}}}`);
  }
  return [...new Set(problems)];
}

/** One article's highlights as Markdown. `origin` is Wallaby's public address, for links back. */
export function renderAnnotationMarkdown(template: string, { entry, highlights, origin }: { entry: MarkdownEntry; highlights: MarkdownHighlight[]; origin: string }): string {
  const wallabyUrl = `${origin.replace(/\/+$/, "")}/entries/${encodeURIComponent(entry.id)}`;
  const entryValues: Record<string, Value> = {
    title: { kind: "text", value: entry.title },
    url: { kind: "url", value: entry.url },
    domain: { kind: "text", value: entry.domain ?? "" },
    author: { kind: "text", value: entry.authors.join(", ") },
    tags: { kind: "list", value: entry.tags },
    saved: { kind: "date", value: isoDate(entry.savedAt) },
    published: { kind: "date", value: entry.publishedAt ? isoDate(entry.publishedAt) : "" },
    wallaby_url: { kind: "url", value: wallabyUrl },
    highlight_count: { kind: "number", value: String(highlights.length) },
  };
  const { frontMatter, body } = splitFrontMatter(template.replace(/\r\n?/g, "\n"));
  const renderedFrontMatter = frontMatter ? frontMatter.replace(placeholder, (match, name: string) => {
    const value = entryValues[name];
    return value ? yamlValue(value) : "";
  }) : "";

  const start = body.search(sectionStart);
  const end = body.search(sectionEnd);
  let renderedBody: string;
  if (start < 0 || end < start) {
    renderedBody = renderMarkdown(body, entryValues);
  } else {
    const before = body.slice(0, start);
    const opening = body.slice(start).match(sectionStart)![0];
    let inner = body.slice(start + opening.length, end);
    const closing = body.slice(end).match(sectionEnd)![0];
    let after = body.slice(end + closing.length);
    // Markers on lines of their own take their line breaks with them.
    if (inner.startsWith("\n")) inner = inner.slice(1);
    if (after.startsWith("\n") && /(^|\n)$/.test(inner)) after = after.slice(1);
    const items = highlights.map((highlight) => renderMarkdown(inner, {
      ...entryValues,
      quote: { kind: "text", value: highlight.quote },
      note: { kind: "text", value: highlight.note },
      color: { kind: "text", value: highlight.color },
      created: { kind: "date", value: isoDate(highlight.createdAt) },
      link: { kind: "url", value: `${wallabyUrl}#annotation-${encodeURIComponent(highlight.id)}` },
    }));
    renderedBody = renderMarkdown(before, entryValues) + items.join("") + renderMarkdown(after, entryValues);
  }
  const output = `${renderedFrontMatter}${renderedBody}`.replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "").trimEnd();
  return `${output}\n`;
}

/** Front matter is a leading `---` block; its placeholders are YAML values. */
function splitFrontMatter(template: string): { frontMatter: string; body: string } {
  const match = /^---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/.exec(template);
  return match ? { frontMatter: match[0], body: template.slice(match[0].length) } : { frontMatter: "", body: template };
}

/**
 * Substitutes Markdown values line by line. A multi-line value repeats the line's leading quote
 * markers and indentation on each line, so a note stays inside its block quote, and a line whose
 * placeholders are all empty is left out rather than leaving a stray `>`.
 */
function renderMarkdown(text: string, values: Record<string, Value>): string {
  const lines = text.split("\n");
  const output: string[] = [];
  for (const line of lines) {
    let used = 0;
    let filled = 0;
    const rendered = line.replace(placeholder, (match, name: string, offset: number) => {
      const value = values[name];
      used++;
      const markdown = value ? markdownValue(value) : "";
      if (markdown) filled++;
      const continuation = /^[\s>]*/.exec(line.slice(0, offset))![0];
      return markdown.split("\n").map((part, partIndex) => (partIndex ? `${continuation}${part}` : part)).join("\n");
    });
    if (used && !filled && /^[\s>]*$/.test(line.replace(placeholder, ""))) continue;
    output.push(rendered.replace(/[ \t]+$/gm, ""));
  }
  return output.join("\n");
}

function markdownValue({ kind, value }: Value): string {
  if (kind === "list") return (value as string[]).map(escapeMarkdown).join(", ");
  if (kind === "url") return linkTarget(value as string);
  if (kind === "text") return escapeMarkdown(value as string);
  return value as string;
}

function yamlValue({ kind, value }: Value): string {
  if (kind === "list") return JSON.stringify(value);
  if (kind === "number" || (kind === "date" && value)) return value as string;
  // JSON strings are YAML double-quoted scalars; line breaks become \n escapes.
  return JSON.stringify(value);
}

/**
 * Escapes text so Markdown (CommonMark plus Obsidian's ==highlights==, %%comments%%, #tags, and
 * $math$) shows it literally. Line breaks are kept; leading indentation, which would turn a line
 * into code, is dropped.
 */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line
      .replace(/^[ \t]+/, "")
      .replace(/[\\`*_[\]<>#|~$]/g, "\\$&")
      .replace(/&(?=#?\w+;)/g, "\\&")
      .replace(/=(?==)/g, "\\=")
      .replace(/%(?=%)/g, "\\%")
      .replace(/^([-+=])/, "\\$1")
      .replace(/^(\d+)([.)])/, "$1\\$2"))
    .join("\n")
    .trim();
}

/** A URL that is safe inside `(…)` and `<…>` and as a bare YAML scalar's contents. */
function linkTarget(url: string): string {
  return url.replace(/[\s()<>\\]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** A file name Obsidian accepts and links to, unique among `used`. */
export function markdownFileName(title: string, used: Set<string>): string {
  const base = title.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 100).trim() || "Untitled";
  let name = `${base}.md`;
  for (let copy = 2; used.has(name.toLowerCase()); copy++) name = `${base} (${copy}).md`;
  used.add(name.toLowerCase());
  return name;
}
