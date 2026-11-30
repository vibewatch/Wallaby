import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", ".tmp/**", ".test-runs/**", "test-results/**", "playwright-report/**", "coverage/**", "generated/**", "prisma/dev.db",
    // Third-party code kept as close to upstream as its fixes allow, so it can be compared and updated.
    "packages/extractor/src/vendor/**"]),
]);
