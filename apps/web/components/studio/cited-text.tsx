import Link from "next/link";
import { Fragment } from "react";

/** A cited source; `paragraph` is set when the source is one paragraph of the article. */
export type SourceRef = { n: number; entryId: string; title: string; paragraph?: number | null };

/** The reader page, scrolled to the cited paragraph when there is one. */
export function sourceHref(source: SourceRef): string {
  return `/entries/${source.entryId}${typeof source.paragraph === "number" ? `#paragraph-${source.paragraph}` : ""}`;
}

/** Turns `[1]` and `[2, 3]` into links to the cited sources. Model output is always rendered as text, never HTML. */
function citations(text: string, sources: SourceRef[], keyPrefix: string): React.ReactNode[] {
  const byNumber = new Map(sources.map((source) => [source.n, source]));
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(/\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]/g)) {
    const numbers = match[1].split(",").map((value) => Number(value.trim()));
    if (!numbers.every((n) => byNumber.has(n))) continue;
    parts.push(text.slice(last, match.index));
    parts.push(
      <span className="citation-group" key={`${keyPrefix}-${match.index}`}>
        {numbers.map((n) => {
          const source = byNumber.get(n)!;
          return <Link key={n} className="citation" href={sourceHref(source)} title={typeof source.paragraph === "number" ? `${source.title}, paragraph ${source.paragraph + 1}` : source.title} aria-label={`Source ${n}: ${source.title}`}>{n}</Link>;
        })}
      </span>,
    );
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return parts;
}

/** Paragraphs and simple bullet lists, with citations. */
export function CitedText({ text, sources = [] }: { text: string; sources?: SourceRef[] }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <div className="cited-text">
      {blocks.map((block, index) => {
        const lines = block.split("\n");
        if (lines.every((line) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(line))) {
          const ordered = /^\s*\d/.test(lines[0]);
          const items = lines.map((line, item) => <li key={item}>{citations(line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").replace(/\*\*/g, ""), sources, `${index}-${item}`)}</li>);
          return ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>;
        }
        return <p key={index}>{lines.map((line, item) => <Fragment key={item}>{item ? <br /> : null}{citations(line.replace(/\*\*/g, ""), sources, `${index}-${item}`)}</Fragment>)}</p>;
      })}
    </div>
  );
}
