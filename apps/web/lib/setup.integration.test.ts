import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { compare } from "bcryptjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

// Prisma reads prisma/schema.prisma from the web app, whichever directory the test runner started in.
const webRoot = new URL("..", import.meta.url).pathname;

const execute = promisify(execFile);
const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let dbModule: typeof import("./db");
let setup: typeof import("./setup");

const admin = { username: "first-admin", password: "a long first-run passphrase", email: "Admin@Example.com" };

beforeAll(async () => {
  directory = join(".test-runs", `setup-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "setup.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], {
    cwd: webRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  dbModule = await import("./db");
  setup = await import("./setup");
}, 30_000);

beforeEach(async () => {
  await dbModule.db.user.deleteMany();
  await dbModule.db.authThrottle.deleteMany();
  await dbModule.db.instanceConfiguration.deleteMany();
});

afterAll(async () => {
  await dbModule?.db.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe("first-run setup", () => {
  it("creates the first administrator only with the printed code, once", async () => {
    const code = await setup.issueSetupCode();
    expect(code).toMatch(/^([2-9A-HJ-NP-Z]{4}-){4}[2-9A-HJ-NP-Z]{4}$/);
    const stored = await dbModule.db.instanceConfiguration.findUniqueOrThrow({ where: { id: "default" } });
    expect(stored.setupCodeHash).not.toContain(code!.replaceAll("-", ""));

    expect(await setup.completeSetup("WRONG-CODE-0000", admin)).toBe("invalid");
    expect(await dbModule.db.user.count()).toBe(0);

    // Spaces, dashes, and case are forgiven when the code is typed in.
    expect(await setup.completeSetup(code!.toLowerCase().replaceAll("-", " "), admin)).toBe("created");
    const user = await dbModule.db.user.findUniqueOrThrow({ where: { username: admin.username }, include: { preference: true } });
    expect(user).toMatchObject({ role: "ADMIN", email: "admin@example.com" });
    expect(user.preference).not.toBeNull();
    expect(await compare(admin.password, user.passwordHash!)).toBe(true);

    expect(await setup.completeSetup(code!, { ...admin, username: "second-admin" })).toBe("complete");
    expect(await dbModule.db.user.count()).toBe(1);
    expect(await setup.needsSetup()).toBe(false);
    expect(await setup.issueSetupCode()).toBeNull();
    expect(await dbModule.db.instanceConfiguration.findUniqueOrThrow({ where: { id: "default" } })).toMatchObject({ setupCodeHash: null, setupCodeExpiresAt: null });
  });

  it("lets only one of two concurrent attempts with the right code succeed", async () => {
    const code = (await setup.issueSetupCode())!;
    const results = await Promise.all([
      setup.completeSetup(code, { ...admin, username: "racer-one" }),
      setup.completeSetup(code, { ...admin, username: "racer-two", email: undefined }),
    ]);
    expect(results.filter((result) => result === "created")).toHaveLength(1);
    expect(await dbModule.db.user.count({ where: { role: "ADMIN" } })).toBe(1);
  });

  it("rejects an expired code and replaces the code on every issue", async () => {
    const issuedAt = new Date("2030-01-01T00:00:00Z");
    const first = (await setup.issueSetupCode(issuedAt))!;
    const second = (await setup.issueSetupCode(issuedAt))!;
    expect(second).not.toBe(first);
    expect(await setup.completeSetup(first, admin, undefined, issuedAt)).toBe("invalid");
    const afterExpiry = new Date(issuedAt.getTime() + setup.SETUP_CODE_LIFETIME_MS + 1);
    expect(await setup.completeSetup(second, admin, undefined, afterExpiry)).toBe("invalid");
    expect(await dbModule.db.user.count()).toBe(0);
  });

  it("keeps the code usable when the chosen username already exists", async () => {
    await dbModule.db.user.create({ data: { username: admin.username, role: "USER" } });
    const code = (await setup.issueSetupCode())!;
    expect(await setup.completeSetup(code, admin)).toBe("taken");
    expect(await setup.completeSetup(code, { ...admin, username: "another-admin" })).toBe("created");
  });

  it("throttles repeated wrong codes from one address without locking out the operator", async () => {
    const code = (await setup.issueSetupCode())!;
    const guesser = new Headers({ "x-forwarded-for": "198.51.100.66" });
    let result: string = "invalid";
    for (let attempt = 0; attempt < 12 && result === "invalid"; attempt += 1) result = await setup.completeSetup(`GUESS${attempt}`, admin, guesser);
    expect(result).toBe("limited");
    expect(await setup.completeSetup(code, admin, guesser)).toBe("limited");
    expect(await dbModule.db.user.count()).toBe(0);
    // Someone else's guesses don't stop the operator, on another address, from finishing setup.
    expect(await setup.completeSetup(code, admin, new Headers({ "x-forwarded-for": "203.0.113.5" }))).toBe("created");
  });

  it("keeps an instance-wide ceiling for guesses from many addresses", async () => {
    await setup.issueSetupCode();
    let result: string = "invalid";
    for (let attempt = 0; attempt < 210 && result === "invalid"; attempt += 1) {
      result = await setup.completeSetup(`GUESS${attempt}`, admin, new Headers({ "x-forwarded-for": `10.0.${attempt >> 8}.${attempt & 255}` }));
    }
    expect(result).toBe("limited");
  }, 60_000);

  it("announces the code in a structured log line, and stays quiet once set up", async () => {
    const lines: string[] = [];
    await setup.announceSetupCode((line) => lines.push(line));
    const announced = JSON.parse(lines[0]) as { event: string; code: string; message: string };
    expect(announced).toMatchObject({ event: "setup.code_issued", message: expect.stringContaining("/setup") });
    expect(await setup.completeSetup(announced.code, admin)).toBe("created");
    await setup.announceSetupCode((line) => lines.push(line));
    expect(lines).toHaveLength(1);
  });
});
