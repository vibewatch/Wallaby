import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetVerifiedSpeechModels, speechModelPath } from "./model-store";
import { SPEECH_MODEL_FILES } from "./speech-models";

const bytes = new TextEncoder().encode("a small stand-in for a voice table");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const files = { "test-model": { "voices/a.bin": { name: "voices/a.bin", source: "https://huggingface.co/x/resolve/abc/voices/a.bin", sha256, bytes: bytes.length } } };

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "speech-models-"));
  vi.stubEnv("WALLABY_SPEECH_MODEL_DIR", directory);
  forgetVerifiedSpeechModels();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe("speech model store", () => {
  it("pins every file of the Chinese model to a revision and a SHA-256", () => {
    const kokoro = SPEECH_MODEL_FILES["kokoro-82m-v1.1-zh-int8"]!;
    expect(Object.keys(kokoro)).toEqual(["model.onnx", "model-fp32.onnx", "voices/zf_001.bin", "voices/zf_002.bin", "voices/zf_003.bin", "voices/zm_009.bin", "voices/zm_010.bin", "voices/zm_011.bin"]);
    for (const file of Object.values(kokoro)) {
      expect(file.source).toMatch(/^https:\/\/huggingface\.co\/onnx-community\/Kokoro-82M-v1\.1-zh-ONNX\/resolve\/[0-9a-f]{40}\//);
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("knows no file under an inherited property name, so such a request is a 404", async () => {
    const fetcher = vi.fn(async () => new Response(bytes));
    for (const [model, name] of [["constructor", "name"], ["__proto__", "toString"], ["toString", "length"], ["test-model", "constructor"], ["test-model", "__proto__"], ["test-model", "hasOwnProperty"]]) {
      await expect(speechModelPath(model, name, { fetcher, files })).resolves.toBeNull();
      await expect(speechModelPath(model, name, { fetcher })).resolves.toBeNull();
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("downloads once, checks the hash, and serves the copy after that", async () => {
    const fetcher = vi.fn(async () => new Response(bytes));
    const [first, second] = await Promise.all([
      speechModelPath("test-model", "voices/a.bin", { fetcher, files }),
      speechModelPath("test-model", "voices/a.bin", { fetcher, files }),
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(first!.path).toBe(path.join(directory, "test-model", "voices", "a.bin"));
    expect(second!.path).toBe(first!.path);
    expect(await readFile(first!.path)).toEqual(Buffer.from(bytes));
    // The scratch directory is gone.
    expect(await readdir(path.join(directory, ".partial"))).toEqual([]);
  });

  it("uses the mirror when one is set", async () => {
    vi.stubEnv("WALLABY_SPEECH_MODEL_MIRROR", "https://mirror.example/");
    const fetcher = vi.fn(async (url: string | URL | Request) => (String(url).startsWith("https://mirror.example/x/") ? new Response(bytes) : new Response(null, { status: 404 })));
    expect(await speechModelPath("test-model", "voices/a.bin", { fetcher: fetcher as typeof fetch, files })).not.toBeNull();
  });

  it("refuses a file whose hash does not match and keeps nothing", async () => {
    const fetcher = vi.fn(async () => new Response(new TextEncoder().encode("a tampered copy of the voice table")));
    await expect(speechModelPath("test-model", "voices/a.bin", { fetcher, files })).rejects.toThrow(/SHA-256/);
    expect(existsSync(path.join(directory, "test-model", "voices", "a.bin"))).toBe(false);
  });

  it("checks a copy put in place by hand, and replaces a wrong one", async () => {
    await speechModelPath("test-model", "voices/a.bin", { fetcher: async () => new Response(bytes), files });
    forgetVerifiedSpeechModels();
    const never = vi.fn(async () => new Response(null, { status: 500 }));
    expect(await speechModelPath("test-model", "voices/a.bin", { fetcher: never, files })).not.toBeNull();
    expect(never).not.toHaveBeenCalled();

    forgetVerifiedSpeechModels();
    await writeFile(path.join(directory, "test-model", "voices", "a.bin"), "x".repeat(bytes.length));
    const fetcher = vi.fn(async () => new Response(bytes));
    await speechModelPath("test-model", "voices/a.bin", { fetcher, files });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("knows nothing of other files", async () => {
    expect(await speechModelPath("test-model", "../secret", { files })).toBeNull();
    expect(await speechModelPath("kokoro-82m-v1.1-zh-int8", "voices/af_heart.bin")).toBeNull();
  });
});
