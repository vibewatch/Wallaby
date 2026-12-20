import { noteContent, noteName } from "./notes";

/** What the plugin remembers between syncs. */
export interface SyncState {
  /** The instance (its address as `instanceBase` gives it) the rest was synced with; `null` before the first sync. */
  instance: string | null;
  /** The `next` of the last finished sync; `null` before the first. */
  cursor: string | null;
  /** The note written for each article, by entry id. */
  notes: Record<string, string>;
  /** Articles whose note a sync couldn't write, by entry id with their title; every sync tries them again. */
  retry: Record<string, string | null>;
}

/** The state to sync `base` with: another instance's starts over, finding its notes again by their `wallaby-id`. */
export function forInstance(state: SyncState, base: string): SyncState {
  if (state.instance === base) return state;
  if (state.instance === null) return { ...state, instance: base };
  return { instance: base, cursor: null, notes: {}, retry: {} };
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
  /** The notes that name their article in a `wallaby-id` property, by entry id. */
  byEntry(): Promise<Map<string, string>>;
}

export interface SyncResult {
  state: SyncState;
  /** Notes created or changed. */
  written: string[];
  /** Articles whose note couldn't be written this time; they are in `state.retry`. */
  failed: { entryId: string; title: string | null; message: string }[];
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
 * note is rewritten from its export, keeping what the reader wrote outside the managed region.
 *
 * An article whose note can't be written (its export failed, the vault refused the file) doesn't hold
 * up the others: it is reported and kept in `retry`, so the cursor can move past it without losing
 * it, and every later sync tries it again until it is written or the article is gone. Only when the
 * changes themselves can't be read does the sync fail whole, leaving the state as it was.
 *
 * `remember` gets the state after each note is written, with the old cursor, so the notes written
 * are known even if the sync never finishes; a note whose state is lost anyway is found again by
 * its `wallaby-id` rather than written twice.
 */
export async function syncHighlights(
  client: WallabyClient, store: NoteStore, folder: string, state: SyncState,
  remember: (state: SyncState) => Promise<void> = async () => {},
): Promise<SyncResult> {
  const { titles, next } = await changedEntries(client, state.cursor);
  for (const [entryId, title] of Object.entries(state.retry)) if (!titles.has(entryId)) titles.set(entryId, title);
  const notes = { ...state.notes };
  const retry: SyncState["retry"] = {};
  const taken = new Set(Object.values(notes).map((path) => path.toLowerCase()));
  let found: Map<string, string> | undefined;
  const written: string[] = [];
  const failed: SyncResult["failed"] = [];
  for (const [entryId, title] of titles) {
    // Only highlights deleted from an article without a note: nothing to update.
    if (!notes[entryId] && title === null) continue;
    try {
      const markdown = await client.markdown(entryId);
      if (markdown === null) continue; // The article was deleted; its note stays as it is.
      let path = notes[entryId];
      let existing = path ? await store.read(path) : null;
      if (!path || existing === null) {
        found ??= await store.byEntry();
        path = found.get(entryId) ?? path ?? await freePath(store, folder, noteName(title!), taken);
        taken.add(path.toLowerCase());
        existing = await store.read(path);
      }
      const content = noteContent(existing, markdown, entryId);
      if (content !== existing) {
        await store.write(path, content);
        written.push(path);
      }
      if (notes[entryId] !== path) {
        notes[entryId] = path;
        await remember({ ...state, notes: { ...notes } });
      }
    } catch (error) {
      retry[entryId] = title;
      failed.push({ entryId, title, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { state: { instance: state.instance, cursor: next, notes, retry }, written, failed };
}

async function freePath(store: NoteStore, folder: string, name: string, taken: Set<string>) {
  const prefix = folder.replace(/^\/+|\/+$/g, "");
  for (let attempt = 1; ; attempt++) {
    const path = `${prefix ? `${prefix}/` : ""}${name}${attempt > 1 ? ` ${attempt}` : ""}.md`;
    if (!taken.has(path.toLowerCase()) && (await store.read(path)) === null) return path;
  }
}
