import { describe, expect, it } from "vitest";

import { clientAddress, identityThrottleKey, trustedProxyHops } from "@/lib/auth-throttle";

describe("authentication throttle identifiers", () => {
  it("normalizes identities without storing the submitted username or email", () => {
    const first = identityThrottleKey(" Reader@Example.COM ");
    expect(first).toBe(identityThrottleKey("reader@example.com"));
    expect(first).toMatch(/^identity:[0-9a-f]{64}$/);
    expect(first).not.toContain("reader");
  });

  it("takes the client address the trusted proxy recorded, from the right", () => {
    // The left-most entries come from the client and are ignored.
    expect(clientAddress(new Headers({ "x-forwarded-for": "198.51.100.7, 203.0.113.9" }), 1)).toBe("203.0.113.9");
    expect(clientAddress(new Headers({ "x-forwarded-for": "198.51.100.7, 203.0.113.9, 10.0.0.2" }), 2)).toBe("203.0.113.9");
    expect(clientAddress(new Headers({ "x-forwarded-for": "2001:db8::1" }), 1)).toBe("2001:db8::1");
  });

  it("accepts only concrete IP addresses and enough proxy entries", () => {
    expect(clientAddress(new Headers({ "x-forwarded-for": "203.0.113.9, spoofed-value" }), 1)).toBeNull();
    expect(clientAddress(new Headers({ "x-forwarded-for": "203.0.113.9" }), 2)).toBeNull();
    expect(clientAddress(new Headers({ "x-forwarded-for": "203.0.113.9" }), 0)).toBeNull();
    expect(clientAddress(new Headers({ "x-real-ip": "2001:db8::1" }), 1)).toBeNull();
    expect(clientAddress(new Headers(), 1)).toBeNull();
  });

  it("reads the number of trusted proxies from WALLABY_TRUSTED_PROXY_HOPS", () => {
    expect(trustedProxyHops({})).toBe(1);
    expect(trustedProxyHops({ WALLABY_TRUSTED_PROXY_HOPS: "0" })).toBe(0);
    expect(trustedProxyHops({ WALLABY_TRUSTED_PROXY_HOPS: " 2 " })).toBe(2);
    expect(trustedProxyHops({ WALLABY_TRUSTED_PROXY_HOPS: "many" })).toBe(1);
  });
});
