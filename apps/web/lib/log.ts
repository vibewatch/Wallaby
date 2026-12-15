import { trace } from "@opentelemetry/api";

import { currentRequestId, currentTraceId } from "./request-context";

/**
 * Wallaby's server log: one JSON object per line on stdout/stderr, for the container's log
 * driver. Every line has `level`, `event`, `service`, `version`, and `timestamp`; an API request's
 * lines add its `requestId`, and lines inside a trace add `traceId` and `spanId` (lib/tracing.ts),
 * or the caller's `traceId` from its `traceparent` when traces aren't recorded here. Fields carry internal ids and counts only, never titles, URLs,
 * article text, tokens, or email addresses. A failure adds `error`: its name, a code when it has
 * one, a sanitized message, and the first stack frames.
 *
 * LOG_LEVEL (`debug`, `info`, `warn`, or `error`; default `info`) drops lines below that level.
 */

export const logLevels = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof logLevels)[number];
export type LogFields = Record<string, unknown>;

const service = "wallaby";
const maximumMessageLength = 300;
const maximumStackFrames = 5;
const reserved = new Set(["level", "event", "service", "version", "timestamp", "requestId", "traceId", "spanId", "error"]);

function configuredLevel(): LogLevel {
  const value = process.env.LOG_LEVEL?.trim().toLowerCase();
  return (logLevels as readonly string[]).includes(value ?? "") ? value as LogLevel : "info";
}

export function logLevelEnabled(level: LogLevel): boolean {
  return logLevels.indexOf(level) >= logLevels.indexOf(configuredLevel());
}

/**
 * The deployed commit when the build has one, else the package version npm runs the app with. Not
 * imported from package.json: next.config.ts loads this file, and its loader resolves no aliases.
 */
export function serviceVersion(): string {
  return process.env.DEPLOYMENT_VERSION?.trim() || process.env.npm_package_version || "dev";
}

/**
 * Removes what an error message may carry about a reader: query strings and fragments of URLs
 * (which can hold tokens), email addresses, and credentials; then shortens it.
 */
export function sanitizeLogText(text: string, limit = maximumMessageLength): string {
  const cleaned = text
    .replace(/\b((?:https?|wss?|ftp):\/\/[^\s?#"'<>()]+)[?#][^\s"'<>()]*/gi, "$1")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
    .replace(/\b(?:wby_|sk-|sk_|whsec_|rk_|pk_)[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > limit ? `${cleaned.slice(0, limit - 1)}…` : cleaned;
}

export type LoggedError = { name: string; code?: string; message: string; stack?: string[] };

/** What a log line keeps of a thrown value. */
export function describeError(error: unknown): LoggedError {
  if (!(error instanceof Error)) return { name: error === null ? "null" : typeof error, message: sanitizeLogText(String(error)) };
  const code = "code" in error && (typeof error.code === "string" || typeof error.code === "number") ? String(error.code).slice(0, 40) : undefined;
  const stack = (error.stack ?? "").split("\n").map((line) => line.trim()).filter((line) => line.startsWith("at ")).slice(0, maximumStackFrames).map((line) => sanitizeLogText(line, 200));
  return { name: error.name || "Error", ...(code ? { code } : {}), message: sanitizeLogText(error.message), ...(stack.length ? { stack } : {}) };
}

/** The JSON line for an event, or null when LOG_LEVEL filters it out (unless `always`, for lines an operator must see). */
export function formatLogLine(level: LogLevel, event: string, fields: LogFields = {}, error?: unknown, { always = false }: { always?: boolean } = {}): string | null {
  if (!always && !logLevelEnabled(level)) return null;
  const requestId = currentRequestId();
  const line: Record<string, unknown> = { level, event, service, version: serviceVersion(), timestamp: new Date().toISOString(), ...(requestId ? { requestId } : {}), ...traceFields() };
  for (const [key, value] of Object.entries(fields)) if (value !== undefined && !reserved.has(key)) line[key] = value;
  if (error !== undefined) line.error = describeError(error);
  return JSON.stringify(line);
}

/** The span being recorded, or the caller's trace when none is. */
function traceFields(): { traceId?: string; spanId?: string } {
  const span = trace.getActiveSpan()?.spanContext();
  if (span && trace.isSpanContextValid(span)) return { traceId: span.traceId, spanId: span.spanId };
  const traceId = currentTraceId();
  return traceId ? { traceId } : {};
}

const writers: Record<LogLevel, (line: string) => void> = {
  debug: (line) => console.debug(line),
  info: (line) => console.info(line),
  warn: (line) => console.warn(line),
  error: (line) => console.error(line),
};

/** Writes one structured log line. Pass the caught value as `error` to log its details. */
export function log(level: LogLevel, event: string, fields: LogFields = {}, error?: unknown): void {
  const line = formatLogLine(level, event, fields, error);
  if (line) writers[level](line);
}
