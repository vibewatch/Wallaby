import { describe, expect, it } from "vitest";

import { bumpOf, nextVersion, parseTitle, releaseNotes, versionCode } from "./version.mjs";

describe("release versions", () => {
  it("reads conventional pull request titles", () => {
    expect(parseTitle("feat(reader): pick a font")).toEqual({ type: "feat", breaking: false });
    expect(parseTitle("fix!: drop the old offline format")).toEqual({ type: "fix", breaking: true });
    expect(parseTitle("Dev")).toBeNull();
    expect(parseTitle("feature: nope")).toBeNull();
    expect(parseTitle("feat:no space")).toBeNull();
  });

  it("bumps by what the change is", () => {
    expect(bumpOf("feat: listening widget")).toBe("minor");
    expect(bumpOf("fix(android): crash on resume")).toBe("patch");
    expect(bumpOf("chore: dependencies")).toBe("patch");
    expect(bumpOf("refactor!: one offline format")).toBe("major");
    expect(bumpOf("fix: storage", "Details\n\nBREAKING CHANGE: old links stop working")).toBe("major");
    expect(() => bumpOf("Merge dev")).toThrow(/not a release title/);
  });

  it("counts versions and build numbers", () => {
    expect(nextVersion("0.1.0", "patch")).toBe("0.1.1");
    expect(nextVersion("0.1.9", "minor")).toBe("0.2.0");
    expect(nextVersion("1.4.2", "major")).toBe("2.0.0");
    expect(versionCode("1.2.3")).toBe(10203);
    expect(() => versionCode("1.100.0")).toThrow(/below 100/);
  });

  it("writes release notes without merge commits", () => {
    const notes = releaseNotes({
      title: "feat: release pipeline",
      pr: "12",
      commits: ["Add dev branch CI", "Merge pull request #11 from vibewatch/dev", "Fix the gate"],
    });
    expect(notes).toBe("feat: release pipeline (#12)\n\n- Add dev branch CI\n- Fix the gate\n");
    expect(releaseNotes({ title: "fix: a", commits: [] })).toBe("fix: a\n");
  });
});
