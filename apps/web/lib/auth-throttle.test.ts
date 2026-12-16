import { describe, expect, it } from "vitest";

import { accountAddressThrottleKey, accountThrottleKey, clientAddress, identityThrottleKey, throttleRules, trustedProxyHops } from "@/lib/auth-throttle";

describe("authentication throttle identifiers", () => {
  it("normalizes identities without storing the submitted username or email", () => {
    const first = identityThrottleKey(" Reader@Example.COM ");
    expect(first).toBe(identityThrottleKey("reader@example.com"));
    expect(first).toMatch(/^identity:[0-9a-f]{64}$/);
    expect(first).not.toContain("reader");
  });

  it("counts sign-in per account, and keeps reset requests and setup on counters of their own", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.9" });
    const signIn = throttleRules.signIn({ userId: "user-1" }, headers).map(({ key }) => key);
    expect(signIn.slice(0, 2)).toEqual([accountAddressThrottleKey("user-1", headers), accountThrottleKey("user-1")]);
    const reset = throttleRules.passwordReset("reader@example.com", headers).map(({ key }) => key);
    const setup = throttleRules.setup(headers);
    expect(reset.some((key) => signIn.includes(key))).toBe(false);
    expect(setup.map(({ key }) => key).some((key) => signIn.includes(key) || reset.includes(key))).toBe(false);
    // Each address has a lower limit than the instance-wide ceiling, which nobody can use up alone.
    expect(setup[0].maximum).toBeLessThan(setup[1].maximum);
    for (const key of [...signIn, ...reset]) expect(key).not.toMatch(/203\.0\.113|reader/);
  });

  it("blocks an account per address, with a far higher ceiling from everywhere", () => {
    const here = throttleRules.signIn({ userId: "user-1" }, new Headers({ "x-forwarded-for": "203.0.113.9" }));
    const there = throttleRules.signIn({ userId: "user-1" }, new Headers({ "x-forwarded-for": "198.51.100.7" }));
    // A stranger's failures fill their own counter, not the owner's.
    expect(here[0].key).not.toBe(there[0].key);
    expect(here[0].maximum).toBe(8);
    expect(here[1]).toEqual(there[1]);
    expect(here[1].maximum).toBeGreaterThanOrEqual(100);
    const settings = throttleRules.currentPassword("user-1");
    expect(settings[0].key).not.toBe(here[0].key);
    expect(settings[1]).toEqual(here[1]);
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
