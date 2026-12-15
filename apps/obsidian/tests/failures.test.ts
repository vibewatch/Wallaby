import { describe, expect, it } from "vitest";

import { FailureNotices, newRequestId, requestFailure } from "../src/failures";

describe("which failed syncs are reported", () => {
  it("reports every failed sync the reader started", () => {
    const notices = new FailureNotices();
    expect([notices.failed(true), notices.failed(true)]).toEqual([true, true]);
  });

  it("reports automatic failures once, at the third in a row, until a sync succeeds", () => {
    const notices = new FailureNotices();
    expect(Array.from({ length: 6 }, () => notices.failed(false))).toEqual([false, false, true, false, false, false]);
    notices.succeeded();
    expect(Array.from({ length: 3 }, () => notices.failed(false))).toEqual([false, false, true]);
  });

  it("does not count failures from before a success", () => {
    const notices = new FailureNotices();
    notices.failed(false);
    notices.failed(false);
    notices.succeeded();
    expect(notices.failed(false)).toBe(false);
  });
});

describe("request ids", () => {
  it("makes a fresh id for each request", () => {
    const ids = new Set(Array.from({ length: 5 }, newRequestId));
    expect(ids.size).toBe(5);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9-]{8,64}$/);
  });

  it("names the request in the error: the server's id, else the header, else the one sent", () => {
    const sent = "11111111-2222-4333-8444-555555555555";
    expect(requestFailure(500, { json: () => ({ error: { code: "internal_error", requestId: "5d0c6f3e-aaaa" } }) }, sent).message).toBe("Wallaby answered 500 (request 5d0c6f3e-aaaa)");
    expect(requestFailure(502, { json: () => { throw new SyntaxError("not JSON"); }, header: "abcdef12" }, sent).message).toBe("Wallaby answered 502 (request abcdef12)");
    expect(requestFailure(401, { json: () => ({ error: { requestId: "<b>bad</b>" } }) }, sent).message).toBe(`Wallaby didn't accept the token (request ${sent})`);
  });
});
