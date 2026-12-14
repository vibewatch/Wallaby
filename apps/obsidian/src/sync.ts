import { noteContent, noteName } from "./notes";

/** What the plugin remembers between syncs. */
export interface SyncState {
  /** The `next` of the last finished sync; `null` before the first. */
  cursor: string | null;
  /** The note written for each article, by entry id. */
  notes: Record<string, string>;
}

export interface ChangePage {
  items: { entryId: string; entry: { id: string; title: string } }[];
  deleted?: { entryId: string }[];
  next: string;
}

/** The instance's API, as the sync uses it. */
export interface WallabyClient {
  changes(since: string | null): Promise<ChangePage>;
  /** The article's highlights rendered with the reader's export template; `null` when the article is gone. */
  markdown(entryId: string): Promise<string | null>;
}

/** The vault, as the sync uses it. Paths are vault paths. */
export interface NoteStore {
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
}

export interface SyncResult {
  state: SyncState;
  /** Notes created or changed. */
  written: string[];
}

/** Every change after the cursor, page by page; a page holds at most 500. */
async function changedEntries(client: WallabyClient, cursor: string | null) {
  const titles = new Map<string, string | null>();
  let since = cursor;
  for (;;) {
    const page = await client.changes(since);
    for (const item of page.items) titles.set(item.entryId, item.entry.title);
    for (const deletion of page.deleted ?? []) if (!titles.has(deletion.entryId)) titles.set(deletion.entryId, null);
    const done = !page.items.length || page.next === since;
    since = page.next;
    if (done) return { titles, next: since };
  }
}

/**
 * Brings the notes up to date with the highlights changed since the last sync: each changed article's
 * note is rewritten from its export, keeping what the reader wrote outside the managed region. The
 * cursor moves only once every note is written, so a failed sync is repeated whole next time.
 */
export async function syncHighlights(client: WallabyClient, store: NoteStore, folder: string, state: SyncState): Promise<SyncResult> {
  const { titles, next } = await changedEntries(client, state.cursor);
  const notes = { ...state.notes };
  const taken = new Set(Object.values(notes).map((path) => path.toLowerCase()));
  const written: string[] = [];
  for (const [entryId, title] of titles) {
    let path: string | undefined = notes[entryId];
    // Only highlights deleted from an article without a note: nothing to update.
    if (!path && title === null) continue;
    const markdown = await client.markdown(entryId);
    if (markdown === null) continue; // The article was deleted; its note stays as it is.
    if (!path) {
      path = await freePath(store, folder, noteName(title!), taken);
      taken.add(path.toLowerCase());
      notes[entryId] = path;
    }
    const existing = await store.read(path);
    const content = noteContent(existing, markdown);
    if (content !== existing) {
      await store.write(path, content);
      written.push(path);
    }
  }
  return { state: { cursor: next, notes }, written };
}

async function freePath(store: NoteStore, folder: string, name: string, taken: Set<string>) {
  const prefix = folder.replace(/^\/+|\/+$/g, "");
  for (let attempt = 1; ; attempt++) {
    const path = `${prefix ? `${prefix}/` : ""}${name}${attempt > 1 ? ` ${attempt}` : ""}.md`;
    if (!taken.has(path.toLowerCase()) && (await store.read(path)) === null) return path;
  }
}
