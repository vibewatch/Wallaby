import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api-auth", () => ({
  authenticateApiRequest: async () => "user-1",
  unauthorized: () => Response.json({ error: { code: "access_denied" } }, { status: 401 }),
}));

/** A body of `chunks` 64 KB chunks, counting how many were read. */
function counted(chunks: number) {
  const state = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulled += 1;
      if (state.pulled > chunks) controller.close();
      else controller.enqueue(new Uint8Array(64 * 1024).fill(32));
    },
  });
  return { body, state };
}

describe("POST /api/feeds/opml", () => {
  it.each([
    ["multipart/form-data; boundary=x", "an upload"],
    ["text/x-opml", "a raw OPML body"],
  ])("refuses %s larger than 2 MB without a declared length (%s), reading no more than the limit", async (type) => {
    const { POST } = await import("@/app/api/feeds/opml/route");
    const { body, state } = counted(200);
    const response = await POST(new Request("https://wallaby.example/api/feeds/opml", { method: "POST", headers: { "content-type": type }, body, duplex: "half" } as RequestInit));
    expect(response.status).toBe(413);
    expect(state.pulled).toBeLessThan(40);
  });
});
