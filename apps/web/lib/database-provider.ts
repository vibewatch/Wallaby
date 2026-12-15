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
 * every connection) unless it has one; null for PostgreSQL. The web app and the worker are two
 * processes writing one file.
 */
export function sqliteDatasourceUrl(url = process.env.DATABASE_URL): string | null {
  if (!url || /^postgres(?:ql)?:/.test(url)) return null;
  if (/[?&]socket_timeout=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}socket_timeout=${sqliteBusyTimeoutMs / 1_000}`;
}
