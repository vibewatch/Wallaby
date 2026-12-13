import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: [{ find: "@", replacement: fileURLToPath(new URL(".", import.meta.url)) }],
  },
  test: {
    name: "web",
    include: ["lib/**/*.test.ts"],
    // Unit tests never reach the Internet Archive; the fallback has its own stubbed tests.
    env: { WALLABY_ARCHIVE_FALLBACK: "false" },
  },
});
