import { afterEach, describe, expect, it, vi } from "vitest";

import { isInstanceEmailConfigured, sendInstanceEmail } from "@/lib/mail";

describe("instance email through the sendmail send API", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("queues a short-lived plain-text message with the client token", async () => {
    vi.stubEnv("SENDMAIL_URL", "http://172.30.0.1:10025");
    vi.stubEnv("SENDMAIL_TOKEN", "send-token");
    vi.stubEnv("TWO_FACTOR_SMTP_HOST", "");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "a".repeat(32) }), { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(isInstanceEmailConfigured()).toBe(true);
    await sendInstanceEmail({ to: "reader@example.test", subject: "Your sign-in code", text: "123456" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("http://172.30.0.1:10025/v1/messages");
    expect(init.headers).toMatchObject({ Authorization: "Bearer send-token" });
    expect(JSON.parse(String(init.body))).toEqual({ to: "reader@example.test", subject: "Your sign-in code", text: "123456", ttlSeconds: 900 });
  });

  it("reports a refused hand-off as an error", async () => {
    vi.stubEnv("SENDMAIL_URL", "http://172.30.0.1:10025");
    vi.stubEnv("SENDMAIL_TOKEN", "send-token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429 })));
    await expect(sendInstanceEmail({ to: "reader@example.test", subject: "S", text: "T" })).rejects.toThrow(/status 429/);
  });

  it("is not configured without sendmail or SMTP", () => {
    vi.stubEnv("SENDMAIL_URL", "");
    vi.stubEnv("SENDMAIL_TOKEN", "");
    vi.stubEnv("TWO_FACTOR_SMTP_HOST", "");
    vi.stubEnv("TWO_FACTOR_EMAIL_FROM", "");
    expect(isInstanceEmailConfigured()).toBe(false);
  });
});
