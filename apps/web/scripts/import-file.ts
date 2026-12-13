import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import { cliImporterSource, findCliUser, importLibrary } from "../lib/cli-operations";
import { db } from "../lib/db";
import { cliBoolean, invocationPath, parseCliArgs } from "./cli-args";

const args = parseCliArgs();
const [identifier, filepath] = args.positionals;

try {
  if (!identifier || !filepath) throw new Error("Usage: npm run import:file -- <user> <filepath> [--importer=wallabag] [--mark-as-read] [--no-fetch] [--queue-only]");
  const user = await findCliUser(identifier);
  const result = await importLibrary({
    userId: user.id,
    source: cliImporterSource(args.options.get("importer") ?? "auto"),
    filename: basename(filepath),
    contents: await readFile(invocationPath(filepath), "utf8"),
    markAsRead: cliBoolean(args, "mark-as-read"),
    noFetch: cliBoolean(args, "no-fetch"),
    queueOnly: cliBoolean(args, "queue-only"),
  });
  console.info(JSON.stringify({ user: user.username, ...result }));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally { await db.$disconnect(); }
