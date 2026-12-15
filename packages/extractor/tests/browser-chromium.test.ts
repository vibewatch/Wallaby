import { createServer, type Server } from "node:http";
import { connect as netConnect, type AddressInfo, type Socket } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createChromiumFactory, type RenderBrowser } from "../src/browser";

// Real Chromium, when Playwright's browser is installed: the proxy must hold for the browser's own
// connections, not just for requests our route handler sees. Skipped where Chromium cannot start.

let site: Server;
let secret: Server;
let sitePort: number;
let secretPort: number;
let secretHits = 0;
let browser: RenderBrowser | null = null;

// "site.test" stands for a public host (tests have none): the proxy vets its public address, then
// the connection is sent to a local server. "rebind.test" resolves to loopback.
const resolve = async (hostname: string) => ({ "site.test": ["93.184.216.34"], "rebind.test": ["127.0.0.1"] } as Record<string, string[]>)[hostname] ?? [];
const connect = (address: string, port: number): Socket => {
  if (address !== "93.184.216.34") throw new Error(`unexpected dial to ${address}:${port}`);
  return netConnect(sitePort, "127.0.0.1");
};

beforeAll(async () => {
  site = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<html><body><article>public page</article></body></html>");
  });
  secret = createServer((_request, response) => {
    secretHits += 1;
    response.end("<html><body>internal secret</body></html>");
  });
  await Promise.all([site, secret].map((server) => new Promise<void>((done) => server.listen(0, "127.0.0.1", done))));
  sitePort = (site.address() as AddressInfo).port;
  secretPort = (secret.address() as AddressInfo).port;
  try {
    browser = await createChromiumFactory({ resolve, connect })();
  } catch {
    browser = null;
  }
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all([site, secret].map((server) => new Promise<void>((done) => server.close(() => done()))));
});

describe("Chromium behind the vetting proxy", () => {
  it("loads public pages and cannot reach loopback, directly or through a rebinding name", async (context) => {
    if (!browser) return context.skip();
    const page = await (await browser.newContext({ userAgent: "test", locale: "en-US", viewport: { width: 800, height: 600 }, serviceWorkers: "block" })).newPage();

    const allowed = await page.goto("http://site.test/", { waitUntil: "domcontentloaded", timeout: 15_000 });
    expect(allowed?.status()).toBe(200);
    expect(await page.content()).toContain("public page");

    for (const url of [`http://127.0.0.1:${secretPort}/`, `http://localhost:${secretPort}/`, `http://rebind.test:${secretPort}/`]) {
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => null);
      expect(response ? await page.content() : "").not.toContain("internal secret");
    }
    expect(secretHits).toBe(0);
  }, 60_000);
});
