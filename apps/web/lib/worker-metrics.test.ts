import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { jobsFinished, registry } from "@/lib/metrics";
import { startMetricsServer, workerMetricsPort } from "@/lib/worker-metrics";

let server: Server | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  registry.reset();
  await new Promise((done) => server ? server.close(done) : done(undefined));
  server = undefined;
});

async function scrape(path: string, token?: string): Promise<Response> {
  vi.spyOn(console, "info").mockImplementation(() => {});
  server ??= await startMetricsServer(0, "127.0.0.1");
  const { port } = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${port}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
}

describe("the worker's metrics server", () => {
  it("serves the registry to a scraper holding the token", async () => {
    vi.stubEnv("WALLABY_METRICS_TOKEN", "a-long-random-metrics-token");
    jobsFinished.inc({ kind: "import", outcome: "succeeded" });
    const response = await scrape("/metrics", "a-long-random-metrics-token");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toContain('wallaby_jobs_total{kind="import",outcome="succeeded"} 1');
  });

  it("answers 401 to a wrong token, and 404 when no token is configured or for other paths", async () => {
    vi.stubEnv("WALLABY_METRICS_TOKEN", "a-long-random-metrics-token");
    expect((await scrape("/metrics", "wrong")).status).toBe(401);
    expect((await scrape("/metrics")).status).toBe(401);
    expect((await scrape("/other", "a-long-random-metrics-token")).status).toBe(404);
    vi.stubEnv("WALLABY_METRICS_TOKEN", "");
    expect((await scrape("/metrics", "a-long-random-metrics-token")).status).toBe(404);
  });

  it("is off unless WALLABY_WORKER_METRICS_PORT is a port", () => {
    expect(workerMetricsPort({})).toBeNull();
    expect(workerMetricsPort({ WALLABY_WORKER_METRICS_PORT: " " })).toBeNull();
    expect(workerMetricsPort({ WALLABY_WORKER_METRICS_PORT: "9464" })).toBe(9464);
    expect(() => workerMetricsPort({ WALLABY_WORKER_METRICS_PORT: "metrics" })).toThrow(/port number/);
  });
});
