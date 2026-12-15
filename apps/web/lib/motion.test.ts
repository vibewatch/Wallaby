import { afterEach, describe, expect, it, vi } from "vitest";

import { scrollBehavior } from "./motion";

describe("scrollBehavior", () => {
  afterEach(() => vi.unstubAllGlobals());

  const withReducedMotion = (reduce: boolean) =>
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: reduce && query === "(prefers-reduced-motion: reduce)" }) });

  it("scrolls smoothly by default", () => {
    withReducedMotion(false);
    expect(scrollBehavior()).toBe("smooth");
  });

  it("jumps when the reader asked to reduce motion", () => {
    withReducedMotion(true);
    expect(scrollBehavior()).toBe("auto");
  });
});
