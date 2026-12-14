import type { Metadata } from "next";

import { LibraryAskPanel } from "@/components/studio/library-ask-panel";
import { requireUser } from "@/lib/auth-user";
import { threadMessages } from "@/lib/ai/ask";
import { studioContext } from "@/lib/ai/studio-view";
import { featureCredits } from "@/lib/billing/plans";
import { db } from "@/lib/db";

export const metadata: Metadata = { title: "Ask my library" };

/** How far back a question looks, in days; empty means the whole library. */
const periods = [["", "Any time"], ["7", "Saved this week"], ["30", "Saved this month"], ["365", "Saved this year"]] as const;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function stringValue(value: string | string[] | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The first day of the period, as `YYYY-MM-DD`. */
function sinceDate(days: string, now = new Date()): string | undefined {
  return days ? new Date(now.getTime() - Number(days) * 86_400_000).toISOString().slice(0, 10) : undefined;
}

export default async function AskLibraryPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser();
  const params = await searchParams;
  const question = stringValue(params.q).slice(0, 4_000);
  const tagParam = stringValue(params.tag).slice(0, 100);
  const period = periods.some(([value]) => value === stringValue(params.since)) ? stringValue(params.since) : "";
  const [tags, studio] = await Promise.all([
    db.tag.findMany({ where: { userId: user.id }, orderBy: { label: "asc" }, select: { label: true, slug: true } }),
    studioContext(user.id),
  ]);
  // The library links here with a tag's slug; conversations are kept per tag label.
  const tag = tags.find((item) => item.slug === tagParam || item.label === tagParam);
  const since = sinceDate(period);
  const { messages } = await threadMessages(user.id, { library: { tag: tag?.label } });

  return (
    <div className="settings-page library-ask-page">
      <header className="settings-header">
        <p className="eyebrow">Wallaby Studio</p>
        <h1>Ask my library</h1>
        <p>Ask a question across everything you saved, or one tag of it. Wallaby finds the paragraphs that speak to it and answers from them, with numbered links to each article and paragraph. {featureCredits.library_ask} credits a question.</p>
      </header>
      <form className="library-ask-scope" aria-label="Which articles to ask">
        <label><span>Articles</span><select name="tag" defaultValue={tag?.slug ?? ""}>
          <option value="">My whole library</option>
          {tags.map((item) => <option key={item.slug} value={item.slug}>#{item.label}</option>)}
        </select></label>
        <label><span>Saved</span><select name="since" defaultValue={period}>{periods.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <button className="secondary-button">Apply</button>
      </form>
      <LibraryAskPanel
        key={`${tag?.label ?? ""}|${since ?? ""}`}
        target={{ library: { tag: tag?.label, since } }}
        initialMessages={messages}
        access={studio.access.library_ask}
        initialQuestion={question || undefined}
      />
    </div>
  );
}
