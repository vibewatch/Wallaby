import { Check, Highlighter, RotateCcw } from "lucide-react";
import Link from "@/components/link";

import { ActionForm } from "@/components/action-form";
import { reviewHighlight } from "@/lib/actions";
import type { ReviewItem } from "@/lib/review";

/** "Today's review" at the top of the library: a few old highlights to remember, or see again soon. */
export function ReviewCard({ items }: { items: ReviewItem[] }) {
  return (
    <section className="review-card" aria-labelledby="review-heading">
      <header>
        <span className="continue-icon"><Highlighter size={20} strokeWidth={1.6} /></span>
        <div>
          <p className="eyebrow">Today&apos;s review</p>
          <h2 id="review-heading">{items.length} {items.length === 1 ? "highlight" : "highlights"} from your reading</h2>
        </div>
        <Link href="/entries/settings#review" className="review-settings">Settings</Link>
      </header>
      <ol>
        {items.map((item) => (
          <li key={item.annotation.id}>
            <div className="review-quote">
              <blockquote>{item.annotation.quote}</blockquote>
              {item.annotation.detached ? <p className="annotation-detached">Not found in the article&apos;s current text</p> : null}
              {item.annotation.text ? <p className="review-note">{item.annotation.text}</p> : null}
              <Link href={`/entries/${item.entry.id}#annotation-${item.annotation.id}`} className="review-source" aria-label={`Open the highlight in ${item.entry.title}`}>
                {item.entry.title}{item.entry.domain ? ` · ${item.entry.domain}` : ""}
              </Link>
            </div>
            <div className="review-actions">
              <ActionForm action={reviewHighlight.bind(null, item.annotation.id, "again")}>
                <button type="submit" className="secondary-button" aria-label={`See again soon: ${item.annotation.quote.slice(0, 60)}`}><RotateCcw size={14} /> See again</button>
              </ActionForm>
              <ActionForm action={reviewHighlight.bind(null, item.annotation.id, "remembered")}>
                <button type="submit" className="secondary-button" aria-label={`Remembered: ${item.annotation.quote.slice(0, 60)}`}><Check size={14} /> Remembered</button>
              </ActionForm>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
