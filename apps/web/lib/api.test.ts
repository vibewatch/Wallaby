import { afterEach, describe, expect, it, vi } from "vitest";

import { apiError, apiRoute } from "@/lib/api";

afterEach(() => vi.restoreAllMocks());

describe("apiRoute", () => {
  it("echoes a valid X-Request-Id and puts it in error bodies", async () => {
    const route = apiRoute(async () => apiError(404, "not_found", "Entry not found"));
    const response = await route(new Request("http://localhost/api/entries/1", { headers: { "X-Request-Id": "android-0001-abcd" } }));
    expect(response.headers.get("X-Request-Id")).toBe("android-0001-abcd");
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "Entry not found", requestId: "android-0001-abcd" } });
  });

  it("makes an id when the client sends none or an invalid one", async () => {
    const route = apiRoute(() => Response.json({ ok: true }));
    const response = await route(new Request("http://localhost/api/tags", { headers: { "X-Request-Id": "bad id!" } }));
    const id = response.headers.get("X-Request-Id");
    expect(id).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(id).not.toBe("bad id!");
  });

  it("answers an unexpected failure with a logged 500 carrying the id", async () => {
    const write = vi.spyOn(console, "error").mockImplementation(() => {});
    const route = apiRoute(async (_request: Request, context: { params: Promise<{ id: string }> }) => {
      await context.params;
      throw new Error("database is locked");
    });
    const response = await route(new Request("http://localhost/api/entries/cmabc123", { method: "PATCH", headers: { "X-Request-Id": "ios-request-0002" } }), { params: Promise.resolve({ id: "cmabc123" }) });
    expect(response.status).toBe(500);
    expect((await response.json()).error).toMatchObject({ code: "internal_error", requestId: "ios-request-0002" });
    expect(JSON.parse(write.mock.calls[0][0] as string)).toMatchObject({ event: "request.failed", requestId: "ios-request-0002", method: "PATCH", route: "/api/entries/[id]", error: { message: "database is locked" } });
  });

  it("sets the header on responses whose headers are immutable", async () => {
    const route = apiRoute(() => Response.redirect("http://localhost/elsewhere", 302));
    const response = await route(new Request("http://localhost/api/x"));
    expect(response.status).toBe(302);
    expect(response.headers.get("X-Request-Id")).toBeTruthy();
  });

  it("leaves error bodies outside a request without an id", async () => {
    expect(await apiError(400, "invalid_request", "No").json()).toEqual({ error: { code: "invalid_request", message: "No" } });
  });
});
