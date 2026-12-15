import { apiError, apiRoute } from "@/lib/api";
import { serviceVersion } from "@/lib/log";
import { metricsAccess } from "@/lib/metrics-access";
import { collectProcess, registry } from "@/lib/metrics";
import { collectDatabase } from "@/lib/metrics-collectors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

collectProcess("web", serviceVersion());
collectDatabase();

/** Prometheus metrics (docs/operations/observability.md), for a scraper holding `WALLABY_METRICS_TOKEN`. */
async function handleGET(request: Request) {
  const access = metricsAccess(request.headers.get("authorization"));
  if (access === null) return apiError(404, "not_found", "Metrics are off on this instance");
  if (access === "denied") return apiError(401, "access_denied", "Authentication required");
  return new Response(await registry.render(), { headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8", "cache-control": "no-store" } });
}

export const GET = apiRoute(handleGET);
