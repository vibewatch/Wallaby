import { describe, expect, it } from "vitest";

import { readingTime } from "./entries";

describe("readingTime", () => {
  it("counts a word with combining marks once, so Hindi and Bengali articles are not timed several times over", () => {
    const hindi = Array.from({ length: 400 }, () => "हिन्दी").join(" ");
    expect(readingTime(hindi)).toBe(2);
    expect(readingTime(Array.from({ length: 400 }, () => "word").join(" "))).toBe(2);
    expect(readingTime("")).toBe(0);
  });
});
