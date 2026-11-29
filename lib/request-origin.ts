const unsafeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * The API also accepts the browser session cookie, and SameSite=Lax still
 * sends that cookie with form posts from sibling subdomains of the same site.
 * Server actions get Next's origin check; API writes get this one. Requests
 * without browser provenance headers (API clients, bearer tokens) are not
 * affected, because only browsers attach ambient cookies.
 */
export function isCrossOriginBrowserWrite(request: Request): boolean {
  if (!unsafeMethods.has(request.method.toUpperCase())) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const host = request.headers.get("x-forwarded-host")?.split(",", 1)[0].trim() || request.headers.get("host");
  try { return new URL(origin).host !== host; }
  catch { return true; }
}
