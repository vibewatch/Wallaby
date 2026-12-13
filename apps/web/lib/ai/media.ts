import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, posix } from "node:path";

import { getMediaRoot, resolveMediaPath } from "@/lib/article-images";

/** Generated audio and images live under the media root, by owner, and are served only to them. */
export function aiMediaPath(userId: string, artifactId: string, extension: "mp3" | "webp"): string {
  if (!/^[A-Za-z0-9_-]+$/.test(userId) || !/^[A-Za-z0-9_-]+$/.test(artifactId)) throw new Error("Invalid media owner");
  return posix.join("ai", userId, `${artifactId}.${extension}`);
}

export async function writeAiMedia(relativePath: string, data: Buffer): Promise<void> {
  const target = resolveMediaPath(relativePath, getMediaRoot());
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data, { mode: 0o640 });
}

export async function aiMediaFile(relativePath: string): Promise<{ path: string; size: number }> {
  const path = resolveMediaPath(relativePath, getMediaRoot());
  return { path, size: (await stat(path)).size };
}

export async function removeAiMedia(relativePath: string | null | undefined): Promise<void> {
  if (relativePath) await rm(resolveMediaPath(relativePath, getMediaRoot()), { force: true });
}

/** Parses a single `bytes=start-end` range; anything else is served whole. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | "invalid" {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start: number;
  let end: number;
  if (!match[1]) { start = Math.max(0, size - Number(match[2])); end = size - 1; }
  else { start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1; }
  if (start > end || start >= size) return "invalid";
  return { start, end };
}
