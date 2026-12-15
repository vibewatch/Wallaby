import { PrismaClient } from "@prisma/client";

import { sqliteBusyTimeoutMs, sqliteDatasourceUrl } from "./database-provider";
import { log } from "./log";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createClient(): PrismaClient {
  const sqliteUrl = sqliteDatasourceUrl();
  const client = new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
    ...(sqliteUrl ? { datasourceUrl: sqliteUrl } : {}),
  });
  // Write-ahead logging lets readers carry on while the other process writes; it stays set in the
  // database file. (The busy timeout is in the address, so every pooled connection has it: a PRAGMA
  // would set it on one.) Not while `next build` loads modules.
  if (sqliteUrl && process.env.NEXT_PHASE !== "phase-production-build") {
    client.$queryRawUnsafe("PRAGMA journal_mode = WAL")
      .catch((error: unknown) => log("warn", "database.sqlite_pragma_failed", { busyTimeoutMs: sqliteBusyTimeoutMs }, error));
  }
  return client;
}

export const db = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;
