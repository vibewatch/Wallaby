import { describe, expect, it } from "vitest";

import { instanceBase } from "../src/instance";

describe("the instance address", () => {
  it("takes an address with or without https:// and a trailing slash", () => {
    expect(instanceBase(" read.example.com/ ")).toEqual({ base: "https://read.example.com" });
    expect(instanceBase("https://example.com/wallaby/")).toEqual({ base: "https://example.com/wallaby" });
    expect(instanceBase("http://127.0.0.1:3000")).toEqual({ base: "http://127.0.0.1:3000" });
    expect(instanceBase("http://localhost:3000/")).toEqual({ base: "http://localhost:3000" });
  });

  it("refuses plain HTTP to another computer, and addresses with more in them", () => {
    expect(instanceBase("http://read.example.com")).toEqual({ problem: "the instance address must start with https://" });
    expect(instanceBase("ftp://read.example.com")).toEqual({ problem: "the instance address must start with https://" });
    expect(instanceBase("https://me:secret@read.example.com")).toHaveProperty("problem");
    expect(instanceBase("https://read.example.com/?a=1")).toHaveProperty("problem");
    expect(instanceBase("https://")).toEqual({ problem: "the instance address isn't a web address" });
  });
});
