import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  { settings: { next: { rootDir: "apps/web/" } } },
  globalIgnores(["**/.next/**", "**/.tmp/**", "**/.test-runs/**", "**/test-results/**", "**/playwright-report/**", "coverage/**",
    ".claude/**", "apps/extension/dist/**", "apps/obsidian/dist/**", "apps/mobile/**", "apps/web/prisma/dev.db",
    // Third-party code kept as close to upstream as its fixes allow, so it can be compared and updated.
    "packages/extractor/src/vendor/**"]),
]);
