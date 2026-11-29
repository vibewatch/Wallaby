import { describe, expect, it } from "vitest";

import { cliBoolean, parseCliArgs } from "../scripts/cli-args";

describe("operator CLI arguments", () => {
  it("keeps positional values and supports equals, following values, and flags", () => {
    const args = parseCliArgs(["demo", "export.json", "--importer=wallabag", "--tags", "one,two", "--queue-only"]);
    expect(args.positionals).toEqual(["demo", "export.json"]);
    expect(args.options.get("importer")).toBe("wallabag");
    expect(args.options.get("tags")).toBe("one,two");
    expect(cliBoolean(args, "queue-only")).toBe(true);
  });

  it("reads explicit true and false values", () => {
    expect(cliBoolean(parseCliArgs(["--mark-as-read=true"]), "mark-as-read")).toBe(true);
    expect(cliBoolean(parseCliArgs(["--mark-as-read=false"]), "mark-as-read")).toBe(false);
  });
});
