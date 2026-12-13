import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["apps/web", "apps/extension", "packages/extractor", "packages/shared"],
  },
});
