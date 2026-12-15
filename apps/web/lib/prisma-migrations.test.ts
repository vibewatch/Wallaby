import { readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const prisma = path.join(__dirname, "..", "prisma");

describe("the SQLite and PostgreSQL migrations", () => {
  it("have a migration of the same name for each change since PostgreSQL's baseline", () => {
    const names = (folder: string) => readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    const postgresql = names(path.join(prisma, "postgresql", "migrations"));
    // PostgreSQL starts from one migration of the schema as it stood then, and a search index.
    const baseline = ["20261010090000_initial", "20261010090100_search"];
    expect(postgresql.slice(0, 2)).toEqual(baseline);
    const since = names(path.join(prisma, "migrations")).filter((name) => name > baseline[1]);
    expect(postgresql.slice(2)).toEqual(since);
  });
});
