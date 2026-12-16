import { describe, expect, it } from "vitest";

import { administratorIssues, passwordIssue } from "@/lib/administrator";

describe("password rule", () => {
  it("asks for 16 characters and at most the 72 bytes bcrypt reads", () => {
    expect(passwordIssue("fifteen chars!!")).toMatch(/at least 16/);
    expect(passwordIssue("sixteen chars!!!")).toBeNull();
    expect(passwordIssue("a".repeat(72))).toBeNull();
    expect(passwordIssue("a".repeat(73))).toMatch(/at most 72 bytes/);
    // Counted in bytes, not characters: 25 three-byte characters are 75 bytes.
    expect(passwordIssue("密".repeat(25))).toMatch(/at most 72 bytes/);
  });

  it("is the rule setup applies too", () => {
    expect(administratorIssues({ username: "owner", password: "short" })).toEqual({ field: "password", message: passwordIssue("short") });
  });
});
