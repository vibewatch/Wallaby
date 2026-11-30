import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: [
      { find: "@wallaby/extractor/node", replacement: fileURLToPath(new URL("./packages/extractor/src/node.ts", import.meta.url)) },
      { find: "@wallaby/extractor", replacement: fileURLToPath(new URL("./packages/extractor/src/index.ts", import.meta.url)) },
      { find: "@", replacement: fileURLToPath(new URL(".", import.meta.url)) },
    ],
  },
  test: {
    include: ["packages/**/*.test.ts", "lib/**/*.test.ts"],
    exclude: ["e2e/**", "node_modules/**", ".next/**"],
    // Unit tests never reach the Internet Archive; the fallback has its own stubbed tests.
    env: { WALLABY_ARCHIVE_FALLBACK: "false" },
  },
});
