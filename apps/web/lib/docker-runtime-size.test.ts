import { describe, expect, it, vi } from "vitest";

import { dockerRuntimeSize } from "../scripts/docker-runtime-size";

describe("Docker runtime size measurement", () => {
  it("measures an unstarted isolated container and removes it with its anonymous volumes", async () => {
    const docker = vi.fn().mockResolvedValueOnce("container-id").mockResolvedValueOnce("551751680").mockResolvedValueOnce("");
    expect(await dockerRuntimeSize("wallaby:test", docker)).toBe(551751680);
    const container = docker.mock.calls[0][0][2];
    expect(container).toMatch(/^wallaby-size-check-[0-9a-f-]+$/);
    expect(docker.mock.calls).toEqual([
      [["create", "--name", container, "--network", "none", "--entrypoint", "node", "wallaby:test", "--version"]],
      [["container", "inspect", "--size", "--format", "{{.SizeRootFs}}", container]],
      [["rm", "--force", "--volumes", container]],
    ]);
  });

  it("cleans up after inspection failure without losing the failure", async () => {
    const error = new Error("inspection failed");
    const docker = vi.fn().mockResolvedValueOnce("container-id").mockRejectedValueOnce(error).mockResolvedValueOnce("");
    await expect(dockerRuntimeSize("wallaby:test", docker)).rejects.toBe(error);
    expect(docker.mock.calls.at(-1)![0].slice(0, 3)).toEqual(["rm", "--force", "--volumes"]);
  });

  it.each(["", "invalid", "-1", "9007199254740992"])("rejects an invalid size %j and still cleans up", async (size) => {
    const docker = vi.fn().mockResolvedValueOnce("container-id").mockResolvedValueOnce(size).mockResolvedValueOnce("");
    await expect(dockerRuntimeSize("wallaby:test", docker)).rejects.toThrow("Invalid unpacked Docker runtime size");
    expect(docker.mock.calls.at(-1)![0].slice(0, 3)).toEqual(["rm", "--force", "--volumes"]);
  });

  it("attempts cleanup even when creation fails", async () => {
    const error = new Error("creation failed");
    const docker = vi.fn().mockRejectedValueOnce(error).mockRejectedValueOnce(new Error("container not found"));
    await expect(dockerRuntimeSize("wallaby:test", docker)).rejects.toBe(error);
    expect(docker.mock.calls.at(-1)![0].slice(0, 3)).toEqual(["rm", "--force", "--volumes"]);
  });
});
