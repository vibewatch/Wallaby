import { afterEach, describe, expect, it, vi } from "vitest";

import { pollDelay, visibleDelay, waitForArtifact } from "./polling";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const respond = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;

describe("waiting for background work", () => {
  it("checks soon at first and then less often", () => {
    expect([0, 2, 3, 5, 6, 11, 12, 40].map(pollDelay)).toEqual([2_000, 2_000, 5_000, 5_000, 10_000, 10_000, 20_000, 20_000]);
  });

  it("returns the artifact once it is finished, trying a failed check again", async () => {
    vi.useFakeTimers();
    const load = vi.fn()
      .mockResolvedValueOnce(respond({ id: "a", status: "running" }))
      .mockResolvedValueOnce(respond({ error: "busy" }, false))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(respond({ id: "a", status: "ready" }));
    const done = waitForArtifact({ id: "a", status: "queued" }, { budgetMs: 60_000, load });
    await vi.runAllTimersAsync();
    expect(await done).toEqual({ id: "a", status: "ready" });
    expect(load).toHaveBeenCalledTimes(4);
    expect(load).toHaveBeenCalledWith("/api/ai/artifacts/a", expect.anything());
  });

  it("gives up after its budget, with the artifact as last seen", async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => respond({ id: "a", status: "running" }));
    const done = waitForArtifact({ id: "a", status: "queued" }, { budgetMs: 10_000, load });
    await vi.runAllTimersAsync();
    expect((await done).status).toBe("running");
    // 2 + 2 + 2 + 5 seconds.
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("stops when the page that wanted it goes away", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const load = vi.fn(async () => respond({ id: "a", status: "running" }));
    const done = waitForArtifact({ id: "a", status: "queued" }, { budgetMs: 60_000, signal: controller.signal, load });
    const settled = expect(done).rejects.toBeDefined();
    controller.abort();
    await settled;
    expect(load).not.toHaveBeenCalled();
    await expect(visibleDelay(1_000, controller.signal)).rejects.toBeDefined();
  });

  it("doesn't count time while the tab is hidden", async () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { visibilityState: "hidden" });
    vi.stubGlobal("document", page);
    let waited = false;
    void visibleDelay(2_000).then(() => { waited = true; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(waited).toBe(false);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1_000);
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(waited).toBe(false);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(waited).toBe(true);
  });
});
