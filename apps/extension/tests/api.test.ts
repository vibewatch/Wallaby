import { describe, expect, it, vi } from "vitest";
import { extensionManifest } from "../manifest";
import { articleUrl, connectionInput, hostPermission, instanceUrl, readerUrl, savedEntry, tagLabels, WallabyClient, ApiError } from "../src/api";

const connection = { baseUrl: "https://reader.example.test", token: "test-only-personal-token" };
const entry = { id: "opaque-id", title: "A real article", tags: ["Ideas"], starred: true, archived: false, extractionFailed: false };

describe("extension connection boundaries", () => {
  it("normalizes instance roots and preserves subdirectory deployments", () => {
    expect(instanceUrl(" https://reader.example.test/library/// ")).toBe("https://reader.example.test/library");
    expect(hostPermission("https://reader.example.test:8443/library")).toBe("https://reader.example.test/*");
  });

  it.each([
    "http://reader.example.test", "ftp://reader.example.test", "https://user:pass@reader.example.test",
    "https://reader.example.test?token=secret", "https://reader.example.test/#fragment", "not-a-url",
  ])("refuses unsafe instance address %s", (value) => {
    expect(() => instanceUrl(value)).toThrow();
  });

  it.each(["http://localhost:3330", "http://127.0.0.1:3330", "http://[::1]:3330"])("permits explicit loopback development: %s", (value) => {
    expect(instanceUrl(value)).toBe(value);
  });

  it.each([null, {}, { ...connection, token: "" }, { ...connection, token: "a\nb" }, { ...connection, token: "x".repeat(4097) }])("rejects invalid stored credentials", (value) => {
    expect(() => connectionInput(value)).toThrow();
  });

  it.each(["chrome://settings/", "about:config", "file:///etc/passwd", "javascript:alert(1)", "https://user:pass@example.test"])("refuses non-article or credential-bearing URLs: %s", (value) => {
    expect(() => articleUrl(value)).toThrow();
  });

  it("keeps HTTPS article parameters and makes safe reader links", () => {
    // A plain #fragment (a heading on the page) is not part of the article: one entry wherever it was shared from.
    expect(articleUrl("https://news.example.test/article?id=42&utm_source=x#section")).toBe("https://news.example.test/article?id=42");
    expect(readerUrl(connection.baseUrl, "../../other")).toBe("https://reader.example.test/entries/..%2F..%2Fother");
    expect(tagLabels("Ideas, design, Ideas, , design thinking")).toEqual(["Ideas", "design", "design thinking"]);
  });
});

describe("extension API transport", () => {
  it("authenticates only with a bearer token, without cookies or redirects", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(entry));
    const result = await new WallabyClient(connection, fetcher).save("https://news.example.test/story");
    expect(result).toEqual({ id: entry.id, title: entry.title, tags: ["Ideas"], archived: false, starred: true, incomplete: false });
    expect(fetcher).toHaveBeenCalledWith(`${connection.baseUrl}/api/entries`, expect.objectContaining({
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      headers: expect.objectContaining({ Authorization: `Bearer ${connection.token}` }),
      body: JSON.stringify({ url: "https://news.example.test/story" }),
    }));
  });

  it("looks up a saved article by its normalized URL in one request", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ items: [entry], page: 1, perPage: 1, total: 1 }));
    expect(await new WallabyClient(connection, fetcher).find("https://news.example.test/story")).toMatchObject({ id: entry.id, tags: ["Ideas"], starred: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe(`${connection.baseUrl}/api/entries?url=${encodeURIComponent("https://news.example.test/story")}`);
  });

  it("reports an unsaved article as missing", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [], page: 1, perPage: 1, total: 0 }));
    expect(await new WallabyClient(connection, fetcher).find("https://news.example.test/story")).toBeNull();
  });

  it("replaces tags with PATCH and passes both false flags explicitly", async () => {
    const changes = { title: "Updated", tags: [], archived: false, starred: false };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(entry));
    await new WallabyClient(connection, fetcher).update("opaque-id", changes);
    expect(fetcher).toHaveBeenCalledWith(`${connection.baseUrl}/api/entries/opaque-id`, expect.objectContaining({ method: "PATCH", body: JSON.stringify(changes) }));
  });

  it("handles a successful bodyless delete", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    await expect(new WallabyClient(connection, fetcher).remove(entry.id)).resolves.toBeUndefined();
  });

  it("sends captured HTML only when requested", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(entry));
    await new WallabyClient(connection, fetcher).save("https://news.example.test/story", undefined, "<article>Readable text</article>");
    expect(fetcher.mock.calls[0][1]?.body).toBe(JSON.stringify({ url: "https://news.example.test/story", content: "<article>Readable text</article>" }));
  });

  it.each([401, 403, 429, 500])("reports HTTP %s without exposing raw proxy responses or credentials", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("secret reverse-proxy configuration", { status }));
    await expect(new WallabyClient(connection, fetcher).tags()).rejects.toThrow(status === 401 ? /token.*rejected/ : status === 403 ? /denied/ : new RegExp(`HTTP ${status}`));
  });

  it("explains a page that answered with an error, and nothing else a 422 carries", async () => {
    const message = "The page does not exist (HTTP 404). Nothing was saved.";
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: "page_unavailable", message, details: { status: 404 } } }, { status: 422 }))
      .mockResolvedValueOnce(Response.json({ error: { code: "something_else", message: "secret proxy detail" } }, { status: 422 }));
    const client = new WallabyClient(connection, fetcher);
    await expect(client.save("https://news.example.test/gone")).rejects.toThrow(message);
    await expect(client.save("https://news.example.test/gone")).rejects.toThrow("Your instance returned HTTP 422");
  });

  it("sends a fresh request id with each request and quotes the server's in errors", async () => {
    const requestId = "5d0c6f3e-1111-2222-3333-444455556666";
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: "internal_error", message: "boom", requestId } }, { status: 500 }))
      .mockResolvedValueOnce(new Response("proxy", { status: 502, headers: { "X-Request-Id": "abcdef12-3456" } }))
      .mockResolvedValueOnce(Response.json({ error: { code: "x", requestId: "<script>not an id</script>" } }, { status: 500 }));
    const client = new WallabyClient(connection, fetcher);
    await expect(client.tags()).rejects.toThrow(`HTTP 500. Please retry when it is available. (request ${requestId})`);
    await expect(client.tags()).rejects.toThrow("(request abcdef12-3456)");
    const error = await client.tags().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).not.toContain("request");
    const sent = fetcher.mock.calls.map(([, init]) => (init?.headers as Record<string, string>)["X-Request-Id"]);
    expect(sent.every((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id!))).toBe(true);
    expect(new Set(sent).size).toBe(3);
  });

  it("tells failures worth retrying from refusals", async () => {
    const statuses = [null, 408, 429, 500, 503, 400, 401, 404, 422];
    expect(statuses.map((status) => new ApiError("x", status, null).retryable)).toEqual([true, true, true, true, true, false, false, false, false]);
  });

  it("reports network and malformed JSON errors explicitly", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(new Response("<html>not JSON</html>"));
    const client = new WallabyClient(connection, fetcher);
    await expect(client.tags()).rejects.toThrow("Could not reach");
    await expect(client.tags()).rejects.toThrow("did not return JSON");
  });

  it("validates server response shapes and marks incomplete extraction", async () => {
    expect(() => savedEntry({})).toThrow("invalid article");
    expect(() => savedEntry({ ...entry, tags: [{ label: "legacy shape" }] })).toThrow("invalid article");
    expect(savedEntry({ ...entry, extractionFailed: true }).incomplete).toBe(true);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ unexpected: true }));
    await expect(new WallabyClient(connection, fetcher).verify()).rejects.toThrow("Wallaby API");
    await expect(new WallabyClient(connection, fetcher).tags()).rejects.toThrow("invalid tag list");
    await expect(new WallabyClient(connection, fetcher).find("https://news.example.test/story")).rejects.toThrow("Wallaby API");
  });
});

describe("browser-specific Manifest V3 packaging", () => {
  it("uses a worker for Chrome and an event page for Firefox", () => {
    expect(extensionManifest("chrome").background).toEqual({ service_worker: "background.js" });
    expect(extensionManifest("firefox").background).toEqual({ scripts: ["background.js"] });
  });

  it.each(["chrome", "firefox"] as const)("does not request persistent browsing or cookie access in %s", (target) => {
    const manifest = extensionManifest(target);
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(["activeTab", "storage", "contextMenus", "scripting", "alarms"]);
    expect(manifest).not.toHaveProperty("host_permissions");
    expect(manifest).not.toHaveProperty("content_scripts");
    expect(manifest).not.toHaveProperty("externally_connectable");
    expect(manifest.content_security_policy.extension_pages).not.toContain("unsafe");
  });
});
