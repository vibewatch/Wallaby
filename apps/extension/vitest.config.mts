import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { name: "extension", include: ["tests/**/*.test.ts"] },
});
