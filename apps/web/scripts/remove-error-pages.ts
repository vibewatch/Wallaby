import { findCliUser, removeErrorPageEntries } from "../lib/cli-operations";
import { db } from "../lib/db";
import { parseCliArgs } from "./cli-args";

const args = parseCliArgs();
const [identifier] = args.positionals;

try {
  const user = identifier ? await findCliUser(identifier) : null;
  const write = args.flags.has("write");
  const result = await removeErrorPageEntries({ userId: user?.id, write });
  for (const entry of result.entries) console.info(JSON.stringify(entry));
  console.info(JSON.stringify({ user: user?.username ?? "all", found: result.found, deleted: result.deleted, ...(write ? {} : { dryRun: "add --write to delete these entries" }) }));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally { await db.$disconnect(); }
