import { describe, expect, it } from "vitest";

import { isCrossOriginBrowserWrite } from "./request-origin";

function request(method: string, headers: Record<string, string>) {
  return new Request("http://127.0.0.1:3000/api/entries", { method, headers });
}

describe("isCrossOriginBrowserWrite", () => {
  it("rejects writes a browser marks as coming from another origin or sibling subdomain", () => {
    expect(isCrossOriginBrowserWrite(request("POST", { "sec-fetch-site": "same-site" }))).toBe(true);
    expect(isCrossOriginBrowserWrite(request("DELETE", { "sec-fetch-site": "cross-site" }))).toBe(true);
    expect(isCrossOriginBrowserWrite(request("POST", { origin: "https://eduloop.genisisiq.com", host: "wallaby.genisisiq.com" }))).toBe(true);
    expect(isCrossOriginBrowserWrite(request("PATCH", { origin: "null", host: "wallaby.genisisiq.com" }))).toBe(true);
  });

  it("allows same-origin writes, including behind a forwarding proxy", () => {
    expect(isCrossOriginBrowserWrite(request("POST", { "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isCrossOriginBrowserWrite(request("POST", { "sec-fetch-site": "none" }))).toBe(false);
    expect(isCrossOriginBrowserWrite(request("PUT", { origin: "https://wallaby.genisisiq.com", host: "wallaby.genisisiq.com" }))).toBe(false);
    expect(isCrossOriginBrowserWrite(request("PUT", { origin: "https://wallaby.genisisiq.com", host: "127.0.0.1:3000", "x-forwarded-host": "wallaby.genisisiq.com" }))).toBe(false);
  });

  it("leaves reads and non-browser clients alone", () => {
    expect(isCrossOriginBrowserWrite(request("GET", { "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isCrossOriginBrowserWrite(request("POST", {}))).toBe(false);
  });
});
