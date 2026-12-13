import { defineConfig } from "@playwright/test";

import base from "../web/playwright.config";

// The companion is exercised against a real, isolated Wallaby server started by the web app's harness.
export default defineConfig({
  ...base,
  testDir: "./tests",
  projects: [
    { name: "chromium-extension", testMatch: "companion.spec.ts" },
    { name: "firefox-extension", testMatch: "firefox.spec.ts" },
  ],
  timeout: 90_000,
});
