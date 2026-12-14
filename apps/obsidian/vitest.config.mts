import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { name: "obsidian", include: ["tests/**/*.test.ts"] },
});
