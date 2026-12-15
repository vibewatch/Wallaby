import { lstat, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/**
 * The persistent storage folder: the parent of the media folder (`/app/storage` in the image,
 * `storage/` beside the app in development). It holds the SQLite database, media, speech models,
 * and the worker's heartbeat.
 */
export function storageRoot(): string {
  const media = process.env.WALLABY_MEDIA_DIR?.trim() || resolve(/* turbopackIgnore: true */ process.cwd(), "storage", "media");
  return dirname(resolve(/* turbopackIgnore: true */ media));
}

export type StorageUsage = { bytes: number; files: number };

async function folderUsage(path: string): Promise<StorageUsage> {
  const total = { bytes: 0, files: 0 };
  const pending = [path];
  while (pending.length) {
    const folder = pending.pop()!;
    let names: string[];
    try { names = await readdir(folder); } catch { continue; }
    for (const name of names) {
      const child = join(folder, name);
      const stats = await lstat(child).catch(() => null);
      if (!stats) continue;
      if (stats.isDirectory()) pending.push(child);
      else if (stats.isFile()) {
        total.bytes += stats.size;
        total.files += 1;
      }
    }
  }
  return total;
}

/**
 * Bytes and files in each top-level folder of the storage folder; loose files at the top (the
 * SQLite database and its journal) are counted under `.`. Symbolic links are not followed.
 */
export async function storageUsage(root = storageRoot()): Promise<Record<string, StorageUsage>> {
  const usage: Record<string, StorageUsage> = {};
  let names: string[];
  try { names = await readdir(root); } catch { return usage; }
  const top = { bytes: 0, files: 0 };
  for (const name of names.sort()) {
    const path = join(root, name);
    const stats = await lstat(path).catch(() => null);
    if (stats?.isDirectory()) usage[name] = await folderUsage(path);
    else if (stats?.isFile()) {
      top.bytes += stats.size;
      top.files += 1;
    }
  }
  if (top.files) usage["."] = top;
  return usage;
}
