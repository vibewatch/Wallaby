export function databaseProvider(): "postgresql" | "sqlite" {
  return /^postgres(?:ql)?:/.test(process.env.DATABASE_URL || "") ? "postgresql" : "sqlite";
}

export function containsText(contains: string): { contains: string; mode?: "insensitive" } {
  return databaseProvider() === "postgresql" ? { contains, mode: "insensitive" } : { contains };
}

/** How long a SQLite query waits for another process's write to finish, rather than failing at once with "database is locked". */
export const sqliteBusyTimeoutMs = 10_000;

/**
 * The SQLite address with a busy timeout (Prisma's `socket_timeout`, in seconds, which it sets on
 * every connection) and one connection per process, unless it says otherwise; null for PostgreSQL.
 * The web app and the worker are two processes writing one file. Within one process, more than one
 * connection only adds waiting: SQLite takes one writer at a time anyway, and a query blocked on the
 * file's lock ties up one of Prisma's few engine threads, so on a machine with few cores an
 * interactive transaction can be left unable to run its next statement until the timeout.
 */
export function sqliteDatasourceUrl(url = process.env.DATABASE_URL): string | null {
  if (!url || /^postgres(?:ql)?:/.test(url)) return null;
  const add = [
    /[?&]socket_timeout=/.test(url) ? null : `socket_timeout=${sqliteBusyTimeoutMs / 1_000}`,
    /[?&]connection_limit=/.test(url) ? null : "connection_limit=1",
  ].filter(Boolean);
  return add.length ? `${url}${url.includes("?") ? "&" : "?"}${add.join("&")}` : url;
}
