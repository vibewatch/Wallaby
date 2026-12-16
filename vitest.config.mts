import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["scripts/release", "apps/web", "apps/extension", "apps/obsidian", "packages/extractor", "packages/shared"],
  },
});
