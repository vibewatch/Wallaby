import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Node-only work lives in modules imported here, so the Edge build never sees Node APIs.
  // A new instance prints its one-time setup code; see lib/setup.ts.
  const [{ announceSetupCode }, { announceServerStart }] = await Promise.all([import("./lib/setup"), import("./lib/server-start")]);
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
  (disconnected ? console.info : console.error)(JSON.stringify({
    level: disconnected ? "info" : "error",
    event: disconnected ? "request.aborted" : "request.failed",
    service: "wallaby",
    errorType: error instanceof Error ? error.name : typeof error,
    digest,
    route: context.routePath,
    routeType: context.routeType,
    router: context.routerKind,
    timestamp: new Date().toISOString(),
  }));
};
