import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Node-only work lives in modules imported here, so the Edge build never sees Node APIs.
  // A new instance prints its one-time setup code; see lib/setup.ts.
  const [{ announceSetupCode }, { announceServerStart }, { startTracing }] = await Promise.all([import("./lib/setup"), import("./lib/server-start"), import("./lib/tracing")]);
  // Before anything else runs, so Next.js's request spans are recorded (when an OTLP endpoint is set).
  startTracing("wallaby-web");
  await announceSetupCode();
  announceServerStart();
}

/**
 * React aborts a streaming render with this message when the browser stops
 * reading it, as when the reader navigates on before a page finishes. That is
 * not a server failure and must not trip alerts on `request.failed`.
 */
const CLIENT_DISCONNECTED = "The destination stream closed early.";

export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  const digest = typeof error === "object" && error !== null && "digest" in error ? String(error.digest) : undefined;
  const disconnected = error instanceof Error && error.message === CLIENT_DISCONNECTED;
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    console.error(JSON.stringify({ level: "error", event: "request.failed", service: "wallaby", route: context.routePath, timestamp: new Date().toISOString() }));
    return;
  }
  const { log } = await import("./lib/log");
  const fields = { digest, route: context.routePath, routeType: context.routeType, router: context.routerKind };
  if (disconnected) log("info", "request.aborted", fields);
  else log("error", "request.failed", fields, error);
};
