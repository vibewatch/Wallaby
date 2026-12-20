import { randomUUID } from "node:crypto";

/** Measures unpacked runtime bytes, without containerd's additional compressed-blob accounting. */
export async function dockerRuntimeSize(image: string, docker: (args: string[]) => Promise<string>): Promise<number> {
  const container = `wallaby-size-check-${randomUUID()}`;
  let created = false;
  try {
    await docker(["create", "--name", container, "--network", "none", "--entrypoint", "node", image, "--version"]);
    created = true;
    const bytes = Number(await docker(["container", "inspect", "--size", "--format", "{{.SizeRootFs}}", container]));
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error(`Invalid unpacked Docker runtime size: ${bytes}`);
    return bytes;
  } finally {
    const cleanup = docker(["rm", "--force", "--volumes", container]);
    if (created) await cleanup;
    else await cleanup.catch(() => {});
  }
}
