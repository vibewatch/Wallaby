import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { log } from "@/lib/log";
import { metricsAccess } from "@/lib/metrics-access";
import { registry } from "@/lib/metrics";

/**
 * The worker's Prometheus metrics on `GET /metrics`, in the same format and with the same
 * `WALLABY_METRICS_TOKEN` as the web app's `/api/metrics`: 404 without a token configured, 401
 * with the wrong one. Anything else is 404.
 */
export async function startMetricsServer(port: number, host = "0.0.0.0"): Promise<Server> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://worker").pathname;
    const access = metricsAccess(request.headers.authorization ?? null);
    const reply = (status: number, body: string, type = "text/plain; charset=utf-8") => {
      response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      response.end(body);
    };
    if (request.method !== "GET" || path !== "/metrics" || access === null) return reply(404, "Not found\n");
    if (access === "denied") return reply(401, "Authentication required\n");
    registry.render().then(
      (text) => reply(200, text, "text/plain; version=0.0.4; charset=utf-8"),
      (error: unknown) => {
        log("error", "metrics.render_failed", {}, error);
        reply(500, "Metrics failed\n");
      },
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  log("info", "worker.metrics_listening", { port: (server.address() as AddressInfo).port });
  return server;
}

/** The port from `WALLABY_WORKER_METRICS_PORT`, or null when unset (no metrics server). */
export function workerMetricsPort(env: Record<string, string | undefined> = process.env): number | null {
  const value = env.WALLABY_WORKER_METRICS_PORT?.trim();
  if (!value) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("WALLABY_WORKER_METRICS_PORT must be a port number from 1 to 65535");
  return port;
}
