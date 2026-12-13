import { describe, expect, it } from "vitest";

import { safeSignInRedirect } from "./sign-in-redirect";

describe("safeSignInRedirect", () => {
  it.each(["//evil.example", "/\\evil.example", "http://wallaby.local//evil.example", "http://wallaby.local/\\evil.example", "https://evil.example/", "javascript:alert(1)", "///evil.example"])(
    "keeps %s on this site", (value) => {
      expect(safeSignInRedirect(value)).toBe("/entries");
    });

  it("keeps a path on this site, with its query and fragment", () => {
    expect(safeSignInRedirect("/entries/abc?saved=1#notes")).toBe("/entries/abc?saved=1#notes");
    expect(safeSignInRedirect(undefined)).toBe("/entries");
  });
});
