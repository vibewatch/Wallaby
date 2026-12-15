import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Whether a scrape may read the metrics: only with `Authorization: Bearer <WALLABY_METRICS_TOKEN>`.
 * Null when no token is configured, and the metrics aren't served at all.
 */
export function metricsAccess(authorization: string | null): "allowed" | "denied" | null {
  const token = process.env.WALLABY_METRICS_TOKEN?.trim();
  if (!token) return null;
  const given = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
  // Compared as digests, so the comparison takes the same time whatever was sent.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(token)) ? "allowed" : "denied";
}
