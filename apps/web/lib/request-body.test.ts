import { describe, expect, it } from "vitest";

import { readBodyWithLimit } from "@/lib/request-body";

/** A body sent in chunks with no declared length; records how many chunks were pulled and whether it was cancelled. */
function chunkedBody(chunks: number, size: number) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled === chunks) return controller.close();
      state.pulled += 1;
      controller.enqueue(new Uint8Array(size).fill(state.pulled));
    },
    cancel() { state.cancelled = true; },
  });
  return { stream, state };
}

describe("readBodyWithLimit", () => {
  it("reads a body within the limit", async () => {
    const { stream } = chunkedBody(3, 4);
    const bytes = await readBodyWithLimit(stream, 12);
    expect(Array.from(bytes!)).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
  });

  it("stops reading and cancels the stream as soon as the limit is passed", async () => {
    const { stream, state } = chunkedBody(1_000, 1024);
    await expect(readBodyWithLimit(stream, 4 * 1024)).resolves.toBeNull();
    expect(state.pulled).toBeLessThan(10);
    expect(state.cancelled).toBe(true);
  });

  it("treats a missing body as empty", async () => {
    expect((await readBodyWithLimit(null, 10))!.byteLength).toBe(0);
  });
});
