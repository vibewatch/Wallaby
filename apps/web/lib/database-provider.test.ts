import { afterEach, describe, expect, it } from "vitest";

import { containsText, databaseProvider, sqliteDatasourceUrl } from "./database-provider";

const original = process.env.DATABASE_URL;
afterEach(() => {
  if (original === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = original;
});

describe("provider-aware text filters", () => {
  it("keeps SQLite filters compatible and adds PostgreSQL case folding", () => {
    process.env.DATABASE_URL = "file:/tmp/test.db";
    expect(databaseProvider()).toBe("sqlite");
    expect(containsText("Reader")).toEqual({ contains: "Reader" });
    process.env.DATABASE_URL = "postgresql://user:password@db/database";
    expect(databaseProvider()).toBe("postgresql");
    expect(containsText("Reader")).toEqual({ contains: "Reader", mode: "insensitive" });
  });
});

describe("the SQLite address", () => {
  it("waits ten seconds for another process's lock, on one connection, unless it says otherwise, and leaves PostgreSQL alone", () => {
    expect(sqliteDatasourceUrl("file:/app/storage/wallaby.db")).toBe("file:/app/storage/wallaby.db?socket_timeout=10&connection_limit=1");
    expect(sqliteDatasourceUrl("file:./dev.db?connection_limit=1")).toBe("file:./dev.db?connection_limit=1&socket_timeout=10");
    expect(sqliteDatasourceUrl("file:./dev.db?socket_timeout=30")).toBe("file:./dev.db?socket_timeout=30&connection_limit=1");
    expect(sqliteDatasourceUrl("file:./dev.db?socket_timeout=30&connection_limit=4")).toBe("file:./dev.db?socket_timeout=30&connection_limit=4");
    expect(sqliteDatasourceUrl("postgresql://user:password@db/database")).toBeNull();
    expect(sqliteDatasourceUrl("")).toBeNull();
  });
});
