import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createPublicLookup, publicDispatcher } from "../src/public-dispatcher";

vi.mock("../src/url", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/url")>();
  // Stand in for a DNS server that passed the pre-request check, then rebinds.
  return { ...actual, assertPublicUrl: vi.fn(async () => undefined) };
});

const { HttpFetcher } = await import("../src/fetcher");

function lookupWith(addresses: { address: string; family: number }[], all = true) {
  const lookup = createPublicLookup((_hostname, _options, callback) => callback(null, addresses));
  return new Promise<{ error: Error | null; result: unknown; family?: number }>((resolve) => {
    lookup("rebind.example", { all }, (error, result, family) => resolve({ error, result, family }));
  });
}

describe("createPublicLookup", () => {
  it("refuses a connection when the hostname now resolves to a private address", async () => {
    expect((await lookupWith([{ address: "127.0.0.1", family: 4 }])).error?.message).toMatch(/non-public address: 127\.0\.0\.1/);
    expect((await lookupWith([{ address: "93.184.216.34", family: 4 }, { address: "169.254.169.254", family: 4 }])).error?.message).toMatch(/169\.254\.169\.254/);
    expect((await lookupWith([{ address: "::ffff:10.0.0.1", family: 6 }])).error?.message).toMatch(/non-public/);
    expect((await lookupWith([])).error?.message).toMatch(/did not resolve/);
  });

  it("returns public addresses in the shape the socket asked for", async () => {
    const addresses = [{ address: "93.184.216.34", family: 4 }, { address: "2606:2800:220:1::1", family: 6 }];
    expect(await lookupWith(addresses)).toEqual({ error: null, result: addresses, family: undefined });
    expect(await lookupWith(addresses, false)).toEqual({ error: null, result: "93.184.216.34", family: 4 });
  });
});

describe("publicDispatcher", () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    server = createServer((_request, response) => response.end("<p>internal service</p>"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://localhost:${(server.address() as AddressInfo).port}/`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("stops real connections to loopback that an ordinary fetch would make", async () => {
    expect((await fetch(url)).status).toBe(200);
    const blocked = fetch(url, { dispatcher: publicDispatcher() } as RequestInit);
    await expect(blocked).rejects.toMatchObject({ cause: { message: expect.stringMatching(/non-public address/) } });
  });

  it("guards HttpFetcher requests even after the hostname passed its pre-request check", async () => {
    const fetcher = new HttpFetcher({ maxRedirects: 3, maxResponseBytes: 100_000, requestTimeoutMs: 5_000, userAgent: "test" });
    await expect(fetcher.fetch(new URL(url))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/^URL resolves to a non-public address: (127\.0\.0\.1|::1)$/) } });
  });
});
