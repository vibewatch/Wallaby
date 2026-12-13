import { describe, expect, it } from "vitest";

import { resolveFetchFallbackFlags } from "@/lib/extractor";

describe("resolveFetchFallbackFlags", () => {
  it("keeps bot profiles and browser rendering off, and the archive on, when nothing is set", () => {
    expect(resolveFetchFallbackFlags({})).toEqual({ botProfiles: false, browserRender: false, archiveFallback: true });
  });

  it("enables bot profiles alone", () => {
    expect(resolveFetchFallbackFlags({ WALLABY_BOT_PROFILES: "true" })).toEqual({ botProfiles: true, browserRender: false, archiveFallback: true });
  });

  it("browser render implies bot profiles", () => {
    expect(resolveFetchFallbackFlags({ WALLABY_BROWSER_RENDER: "true" })).toEqual({ botProfiles: true, browserRender: true, archiveFallback: true });
  });

  it.each(["0", "false", "No", " off "])("turns the archive off with %j", (value) => {
    expect(resolveFetchFallbackFlags({ WALLABY_ARCHIVE_FALLBACK: value }).archiveFallback).toBe(false);
  });

  it.each(["", "1", "true", "on"])("keeps the archive on with %j", (value) => {
    expect(resolveFetchFallbackFlags({ WALLABY_ARCHIVE_FALLBACK: value }).archiveFallback).toBe(true);
  });

  it.each(["1", "true", "TRUE", "yes", "on", " On "])("treats %j as enabled", (value) => {
    expect(resolveFetchFallbackFlags({ WALLABY_BOT_PROFILES: value }).botProfiles).toBe(true);
  });

  it.each(["0", "false", "no", "off", "", "maybe"])("treats %j as disabled", (value) => {
    expect(resolveFetchFallbackFlags({ WALLABY_BOT_PROFILES: value }).botProfiles).toBe(false);
  });
});
