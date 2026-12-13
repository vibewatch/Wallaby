import { defineConfig, devices } from "@playwright/test";

import { e2eBaseUrl, e2eEnvironment, e2ePort, webRoot } from "./e2e/environment";

Object.assign(process.env, e2eEnvironment);

export default defineConfig({
  testDir: "./e2e",
  globalSetup: `${webRoot}/e2e/global-setup.ts`,
  globalTeardown: `${webRoot}/e2e/global-teardown.ts`,
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: "list",
  use: {
    baseURL: e2eBaseUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop-chrome", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chrome", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    // A fresh checkout has no Prisma client yet; generate it so the build can type check.
    command: `npm run db:generate && npm run build && npm run start -- --hostname 127.0.0.1 --port ${e2ePort}`,
    cwd: webRoot,
    env: e2eEnvironment,
    // Liveness needs no database; global setup creates it after the server starts.
    url: `${e2eBaseUrl}/api/health/live`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
