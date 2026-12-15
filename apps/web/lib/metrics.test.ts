import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { metricsAccess } from "@/lib/metrics-access";
import { apiRoutePatterns, Counter, Histogram, registry, routePattern } from "@/lib/metrics";

function routes(folder: string, prefix = ""): string[] {
  return readdirSync(folder).flatMap((name) => {
    const full = path.join(folder, name);
    if (statSync(full).isDirectory()) return routes(full, `${prefix}/${name}`);
    return name === "route.ts" ? [prefix] : [];
  });
}

describe("metrics", () => {
  afterEach(() => {
    delete process.env.WALLABY_METRICS_TOKEN;
  });

  it("labels each API route by its pattern, never by ids", () => {
    expect([...apiRoutePatterns].sort()).toEqual(routes(path.join(__dirname, "..", "app", "api")).sort());
    expect(routePattern("/api/entries/ckx1y2z3")).toBe("/api/entries/[id]");
    expect(routePattern("/api/listen-queue/bulk")).toBe("/api/listen-queue/bulk");
    expect(routePattern("/api/entries/abc/annotations/export.md")).toBe("/api/entries/[id]/annotations/export.md");
    expect(routePattern("/api/speech-models/kokoro/voices/af.bin")).toBe("/api/speech-models/[model]/[...file]");
    expect(routePattern("/api/nothing-here/123")).toBe("other");
  });

  it("writes counters and histograms in Prometheus's text format", async () => {
    const requests = new Counter("test_requests_total", "Requests");
    requests.inc({ route: "/api/entries", status: "200" });
    requests.inc({ status: "200", route: "/api/entries" }, 2);
    requests.inc({ route: 'a"b\\c' });
    expect(requests.render()).toBe([
      "# HELP test_requests_total Requests",
      "# TYPE test_requests_total counter",
      'test_requests_total{route="/api/entries",status="200"} 3',
      'test_requests_total{route="a\\"b\\\\c"} 1',
    ].join("\n"));

    const duration = new Histogram("test_seconds", "Time", [0.1, 1]);
    duration.observe({ route: "/x" }, 0.05);
    duration.observe({ route: "/x" }, 0.5);
    duration.observe({ route: "/x" }, 3);
    expect(duration.render().split("\n").slice(2)).toEqual([
      'test_seconds_bucket{route="/x",le="0.1"} 1',
      'test_seconds_bucket{route="/x",le="1"} 2',
      'test_seconds_bucket{route="/x",le="+Inf"} 3',
      'test_seconds_sum{route="/x"} 3.55',
      'test_seconds_count{route="/x"} 3',
    ]);
  });

  it("reports a collector that fails instead of failing the scrape", async () => {
    registry.collect("broken", () => { throw new Error("database down"); });
    const text = await registry.render();
    expect(text).toContain('wallaby_metrics_collector_failed{collector="broken"} 1');
    registry.collect("broken", () => undefined);
    expect(await registry.render()).toContain('wallaby_metrics_collector_failed{collector="broken"} 0');
  });

  it("serves metrics only to a scraper with the configured token", () => {
    expect(metricsAccess("Bearer anything")).toBeNull();
    process.env.WALLABY_METRICS_TOKEN = "scrape-secret";
    expect(metricsAccess(null)).toBe("denied");
    expect(metricsAccess("Bearer wrong")).toBe("denied");
    expect(metricsAccess("Bearer scrape-secret")).toBe("allowed");
  });
});
