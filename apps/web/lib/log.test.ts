import { afterEach, describe, expect, it, vi } from "vitest";

import { describeError, formatLogLine, log, sanitizeLogText } from "@/lib/log";
import { parseRequestId, requestIdFor, runWithRequestContext } from "@/lib/request-context";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sanitizeLogText", () => {
  it("drops query strings and fragments from URLs", () => {
    expect(sanitizeLogText("GET https://example.com/a/b?token=secret&x=1 failed; see http://h.test/p#frag"))
      .toBe("GET https://example.com/a/b failed; see http://h.test/p");
  });

  it("removes email addresses and credentials", () => {
    expect(sanitizeLogText("No account for reader@example.com")).toBe("No account for [email]");
    expect(sanitizeLogText("Authorization: Bearer abc.def-123 rejected")).toBe("Authorization: Bearer [redacted] rejected");
    expect(sanitizeLogText("token wby_0123456789abcdef is expired")).toBe("token [redacted] is expired");
  });

  it("collapses whitespace and shortens long messages", () => {
    expect(sanitizeLogText("a\n\n  b")).toBe("a b");
    const long = sanitizeLogText("x".repeat(1_000));
    expect(long).toHaveLength(300);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("describeError", () => {
  it("keeps the name, code, sanitized message, and five stack frames", () => {
    const error = Object.assign(new TypeError("fetch https://feed.test/rss?key=1 failed"), { code: "ECONNRESET" });
    error.stack = ["TypeError: fetch failed", ...Array.from({ length: 8 }, (_, index) => `    at frame${index} (/app/lib/x.ts:${index}:1)`)].join("\n");
    expect(describeError(error)).toEqual({
      name: "TypeError",
      code: "ECONNRESET",
      message: "fetch https://feed.test/rss failed",
      stack: ["at frame0 (/app/lib/x.ts:0:1)", "at frame1 (/app/lib/x.ts:1:1)", "at frame2 (/app/lib/x.ts:2:1)", "at frame3 (/app/lib/x.ts:3:1)", "at frame4 (/app/lib/x.ts:4:1)"],
    });
  });

  it("describes thrown values that are not errors", () => {
    expect(describeError("plain")).toEqual({ name: "string", message: "plain" });
  });
});

describe("log", () => {
  it("writes one JSON line with the standard fields", () => {
    vi.stubEnv("DEPLOYMENT_VERSION", "abc123");
    const line = JSON.parse(formatLogLine("error", "feeds.check_failed", { subscriptionId: "s1", skipped: undefined }, new Error("boom"))!);
    expect(line).toMatchObject({ level: "error", event: "feeds.check_failed", service: "wallaby", version: "abc123", subscriptionId: "s1", error: { name: "Error", message: "boom" } });
    expect(line).not.toHaveProperty("skipped");
    expect(Number.isNaN(Date.parse(line.timestamp))).toBe(false);
  });

  it("does not let fields replace the standard ones", () => {
    const line = JSON.parse(formatLogLine("info", "x", { level: "error", service: "other" })!);
    expect(line).toMatchObject({ level: "info", service: "wallaby" });
  });

  it("honours LOG_LEVEL, defaulting to info", () => {
    expect(formatLogLine("debug", "speech.plan")).toBeNull();
    expect(formatLogLine("info", "x")).not.toBeNull();
    vi.stubEnv("LOG_LEVEL", "debug");
    expect(formatLogLine("debug", "speech.plan")).not.toBeNull();
    vi.stubEnv("LOG_LEVEL", "error");
    expect(formatLogLine("warn", "x")).toBeNull();
    expect(formatLogLine("warn", "x", {}, undefined, { always: true })).not.toBeNull();
    vi.stubEnv("LOG_LEVEL", "loud");
    expect(formatLogLine("info", "x")).not.toBeNull();
  });

  it("writes errors to stderr and adds the current request id", () => {
    const write = vi.spyOn(console, "error").mockImplementation(() => {});
    runWithRequestContext({ requestId: "req-12345678" }, () => log("error", "ai.ask.failed", {}, new Error("x")));
    expect(JSON.parse(write.mock.calls[0][0] as string)).toMatchObject({ event: "ai.ask.failed", requestId: "req-12345678" });
  });
});

describe("request ids", () => {
  it("accepts 8 to 64 letters, digits, and hyphens", () => {
    expect(parseRequestId("abcd-1234")).toBe("abcd-1234");
    expect(parseRequestId(" 0f8fad5b-d9cb-469f-a165-70867728950e ")).toBe("0f8fad5b-d9cb-469f-a165-70867728950e");
    expect(parseRequestId("short")).toBeNull();
    expect(parseRequestId("x".repeat(65))).toBeNull();
    expect(parseRequestId("has space in it")).toBeNull();
    expect(parseRequestId("semi;colon1")).toBeNull();
    expect(parseRequestId(null)).toBeNull();
  });

  it("uses the client's id when valid, else makes one", () => {
    expect(requestIdFor(new Request("http://localhost/api/x", { headers: { "X-Request-Id": "client-id-0001" } }))).toBe("client-id-0001");
    const made = requestIdFor(new Request("http://localhost/api/x", { headers: { "X-Request-Id": "<script>" } }));
    expect(parseRequestId(made)).toBe(made);
  });
});

describe("trace ids in log lines", () => {
  it("names the caller's trace from its traceparent when no span is recorded here", async () => {
    const { requestContextFor, runWithRequestContext, traceIdFrom } = await import("@/lib/request-context");
    expect(traceIdFrom("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(traceIdFrom("00-00000000000000000000000000000000-00f067aa0ba902b7-01")).toBeNull();
    expect(traceIdFrom("garbage")).toBeNull();
    const request = new Request("https://wallaby.test/api/entries", { headers: { traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", "x-request-id": "phone-request-1" } });
    const line = runWithRequestContext(requestContextFor(request), () => formatLogLine("info", "test.event", { traceId: "spoofed" }));
    expect(JSON.parse(line!)).toMatchObject({ requestId: "phone-request-1", traceId: "4bf92f3577b34da6a3ce929d0e0e4736" });
  });
});
