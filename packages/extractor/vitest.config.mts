import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "extractor",
    include: ["tests/**/*.test.ts"],
    // Unit tests never reach the Internet Archive; the fallback has its own stubbed tests.
    env: { WALLABY_ARCHIVE_FALLBACK: "false" },
  },
});
