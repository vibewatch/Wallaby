import type { Metadata } from "next";

import { QueueList } from "@/components/listening/queue-list";
import { requireUser } from "@/lib/auth-user";
import { listQueue } from "@/lib/listening/queue";

export const metadata: Metadata = { title: "Listen queue" };

export default async function QueuePage() {
  const user = await requireUser();
  const items = await listQueue(user.id);
  return (
    <div className="library-page queue-page">
      <header className="library-header">
        <div><p className="eyebrow">Listen</p><h1>Queue<span className="heading-count" aria-hidden="true">{items.length}</span></h1><p>Articles and audio overviews play one after another, on every device.</p></div>
      </header>
      <QueueList initialItems={items} />
    </div>
  );
}
