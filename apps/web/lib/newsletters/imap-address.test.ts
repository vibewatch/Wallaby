import { afterEach, describe, expect, it, vi } from "vitest";

import { imapAddress } from "@/lib/newsletters/imap-address";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("imapAddress", () => {
  it("resolves the host once and connects to a checked public address", async () => {
    const resolve = vi.fn(async () => ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"]);
    await expect(imapAddress("imap.example.com", resolve)).resolves.toBe("93.184.215.14");
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("refuses a host when any of its addresses is private", async () => {
    // A rebinding answer: one public address alongside a private one.
    const resolve = vi.fn(async () => ["93.184.215.14", "10.0.0.5"]);
    await expect(imapAddress("imap.example.com", resolve)).rejects.toThrow("non-public address");
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("never connects to an address other than the one it checked", async () => {
    let call = 0;
    // A DNS server that answers with a public address first, then with loopback.
    const resolve = vi.fn(async () => (call++ === 0 ? ["93.184.215.14"] : ["127.0.0.1"]));
    await expect(imapAddress("imap.example.com", resolve)).resolves.toBe("93.184.215.14");
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("refuses private literal addresses and local names without a lookup", async () => {
    const resolve = vi.fn(async () => ["93.184.215.14"]);
    await expect(imapAddress("127.0.0.1", resolve)).rejects.toThrow("non-public address");
    await expect(imapAddress("mail.localhost", resolve)).rejects.toThrow("Private hostname");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("allows private addresses when the operator opts in", async () => {
    vi.stubEnv("WALLABY_IMAP_ALLOW_PRIVATE_HOSTS", "true");
    const resolve = vi.fn(async () => ["192.168.1.20"]);
    await expect(imapAddress("mail.internal", resolve)).resolves.toBe("192.168.1.20");
    await expect(imapAddress("10.0.0.5", resolve)).resolves.toBe("10.0.0.5");
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("reports a host that does not resolve", async () => {
    await expect(imapAddress("imap.example.com", async () => [])).rejects.toThrow("did not resolve");
  });
});
