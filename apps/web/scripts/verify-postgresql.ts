import { execFile, spawn } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { dockerRuntimeSize } from "./docker-runtime-size";

const execute = promisify(execFile);
const suffix = `${process.pid}-${Date.now()}`;
const image = process.env.WALLABY_TEST_IMAGE || `wallaby-postgresql-check:${suffix}`;
const network = `wallaby-postgresql-${suffix}`;
const postgres = `wallaby-postgresql-db-${suffix}`;
const web = `wallaby-postgresql-web-${suffix}`;
const volume = `wallaby-postgresql-data-${suffix}`;
const password = "Test-only-acceptance-password-123";
const environment = [
  "--env", `DATABASE_URL=postgresql://app_wallaby:database-test-only@${postgres}:5432/app_wallaby`,
  "--env", "AUTH_SECRET=postgresql-container-only-auth-key-at-least-32-characters",
  "--env", "AUTH_TRUST_HOST=true",
  "--env", "AUTH_URL=http://localhost:3000",
];

async function docker(args: string[]) {
  return (await execute("docker", args, { maxBuffer: 20 * 1024 * 1024 })).stdout.trim();
}

async function run(args: string[]) {
  return docker(["run", "--rm", "--network", network, ...environment, "--entrypoint", "npm", image, ...args]);
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "wallaby-postgresql-acceptance-"));
  try {
    if (!process.env.WALLABY_TEST_IMAGE) {
      await new Promise<void>((resolve, reject) => {
        const child = spawn("docker", ["build", "--build-arg", "DATABASE_PROVIDER=postgresql", "--tag", image, "."], { cwd: new URL("../../..", import.meta.url).pathname, stdio: "inherit" });
        child.once("error", reject);
        child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`PostgreSQL image build exited ${code}`)));
      });
    }
    const imageBytes = await dockerRuntimeSize(image, docker);
    // 650 MB plus the on-device voice Wallaby serves itself (ONNX Runtime WASM and the Paradee model, about 23 MB).
    assert.ok(imageBytes <= 700_000_000, `PostgreSQL image exceeded the 700 MB unpacked runtime size budget: ${imageBytes}`);
    await docker(["network", "create", network]);
    await docker(["run", "--detach", "--name", postgres, "--network", network, "--env", "POSTGRES_PASSWORD=database-test-only", "postgres:16-bookworm"]);
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try { await docker(["exec", postgres, "pg_isready", "--host", "127.0.0.1", "--username", "postgres"]); ready = true; break; }
      catch { await delay(500); }
    }
    assert.ok(ready, "PostgreSQL did not become ready");
    await docker(["exec", postgres, "psql", "-X", "-U", "postgres", "--set=ON_ERROR_STOP=1", "-c", "CREATE ROLE app_wallaby LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD 'database-test-only';"]);
    await docker(["exec", postgres, "psql", "-X", "-U", "postgres", "--set=ON_ERROR_STOP=1", "-c", "CREATE DATABASE app_wallaby OWNER app_wallaby;"]);
    await run(["run", "db:migrate"]);
    await run(["run", "db:validate"]);
    // Seed through the operator commands the image ships: an administrator, then one imported article.
    assert.ok((await docker(["run", "--rm", "--network", network, ...environment,
      "--env", "BOOTSTRAP_ADMIN_USERNAME=acceptance-reader", "--env", `BOOTSTRAP_ADMIN_PASSWORD=${password}`,
      "--entrypoint", "npm", image, "run", "users:bootstrap"])).includes("Administrator created."));
    await chmod(directory, 0o755);
    await writeFile(join(directory, "seed.json"), JSON.stringify([{
      url: "https://acceptance.example/article", title: "Portable reading", tags: ["Migration"],
      content: `<article><p>${"A portable article kept in PostgreSQL. ".repeat(30)}</p></article>`,
    }]), { mode: 0o644 });
    assert.ok((await docker(["run", "--rm", "--network", network, ...environment, "--volume", `${directory}:/seed:ro`,
      "--entrypoint", "npm", image, "run", "import:file", "--", "acceptance-reader", "/seed/seed.json", "--importer=wallabag", "--no-fetch",
    ])).includes('"imported":1'), "The import operator did not save the seed article");
    const seededId = await docker(["exec", postgres, "psql", "-X", "-U", "postgres", "--dbname", "app_wallaby", "-At", "-c", 'SELECT id FROM "Entry" WHERE title = \'Portable reading\';']);
    assert.ok(seededId, "The seed article was not stored");
    assert.ok((await docker(["run", "--rm", "--network", network, ...environment, "--entrypoint", "node", image, "runtime/scripts/postgresql-smoke.mjs"])).includes("one-use authentication passed"));
    const runtime = await docker(["run", "--rm", "--network", network, ...environment, "--entrypoint", "node", image, "runtime/scripts/runtime-smoke.mjs"]);
    assert.ok(runtime.includes("native-roundtrip"), "Native image/PDF runtime proof failed");
    console.log(runtime);
    const runtimeResult: unknown = JSON.parse(runtime.slice(runtime.lastIndexOf("\n") + 1));
    assert.ok((await run(["run", "maintenance:prune", "--", "--dry-run"])).includes('"dryRun":true'));
    assert.ok((await run(["run", "export:library", "--", "acceptance-reader", "/tmp/operator-export.json"])).includes('"entries":2'));
    await writeFile(join(directory, "operator-import.json"), JSON.stringify([{
      url: "https://operator.example/article", title: "Compiled operator import",
      content: `<article><p>${"Compiled operator content. ".repeat(40)}</p></article>`,
      tags: ["operator"],
    }]), { mode: 0o644 });
    const operatorImport = await docker([
      "run", "--rm", "--network", network, ...environment,
      "--volume", `${directory}:/seed:ro`, "--entrypoint", "npm", image,
      "run", "import:file", "--", "acceptance-reader", "/seed/operator-import.json", "--importer=wallabag",
    ]);
    assert.ok(operatorImport.includes('"imported":1'), "Compiled import operator did not save its fixture");
    await docker(["exec", postgres, "pg_dump", "-U", "postgres", "--format=custom", "--no-owner", "--no-acl", "--dbname", "app_wallaby", "--file", "/tmp/prior.dump"]);
    await docker(["exec", postgres, "psql", "-X", "-U", "postgres", "--dbname", "app_wallaby", "--set=ON_ERROR_STOP=1", "-c", 'CREATE TABLE "RollbackProbe" (id INTEGER);']);
    await docker(["exec", postgres, "psql", "-X", "-U", "postgres", "--dbname", "app_wallaby", "--set=ON_ERROR_STOP=1", "-c", "DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION app_wallaby;"]);
    await docker(["exec", postgres, "pg_restore", "-U", "postgres", "--exit-on-error", "--clean", "--if-exists", "--no-owner", "--no-acl", "--role", "app_wallaby", "--dbname", "app_wallaby", "/tmp/prior.dump"]);
    assert.equal(await docker(["exec", postgres, "psql", "-X", "-U", "postgres", "--dbname", "app_wallaby", "-At", "-c", `SELECT count(*) FROM "Entry" WHERE id = '${seededId}';`]), "1");
    assert.equal(await docker(["exec", postgres, "psql", "-X", "-U", "postgres", "--dbname", "app_wallaby", "-At", "-c", "SELECT to_regclass('public.\"RollbackProbe\"') IS NULL;"]), "t", "Rollback must remove new candidate schema objects");
    await docker(["run", "--detach", "--name", web, "--network", network, "--publish", "127.0.0.1::3000", "--volume", `${volume}:/app/storage`, ...environment, image]);
    const port = (await docker(["port", web, "3000/tcp"])).match(/:(\d+)$/)?.[1];
    assert.ok(port);
    const origin = `http://127.0.0.1:${port}`;
    ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        const response = await fetch(`${origin}/api/health/ready`, { signal: AbortSignal.timeout(1000) });
        if (response.ok) { ready = true; break; }
      } catch { /* Startup can precede the HTTP listener. */ }
      await delay(500);
    }
    assert.ok(ready, "PostgreSQL web process did not become ready");
    assert.equal((await fetch(`${origin}/auth/signin`)).status, 200);
    const cookies = new Map<string, string>();
    async function request(path: string, init: RequestInit = {}) {
      const response = await fetch(`${origin}${path}`, { ...init, redirect: "manual", headers: {
        cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        ...init.headers,
      } });
      for (const header of response.headers.getSetCookie()) {
        const pair = header.split(";", 1)[0];
        const separator = pair.indexOf("=");
        cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
      }
      return response;
    }
    assert.equal((await request("/api/entries")).status, 401);
    const { csrfToken } = await (await request("/api/auth/csrf")).json() as { csrfToken: string };
    await request("/api/auth/callback/credentials", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "X-Auth-Return-Redirect": "1" },
      body: new URLSearchParams({ csrfToken, username: "acceptance-reader", password, callbackUrl: "/entries" }),
    });
    const session = await (await request("/api/auth/session")).json() as { user?: { id: string; role: string } };
    assert.ok(session.user?.id, "The bootstrapped administrator must sign in through standalone HTTP auth");
    assert.equal(session.user?.role, "ADMIN");
    assert.equal((await request("/entries")).status, 200);
    assert.equal((await request(`/entries/${seededId}`)).status, 200);
    const exportedPdf = await request(`/export/pdf?id=${seededId}`);
    assert.equal(exportedPdf.status, 200, "Standalone HTTP PDF export must load its native/runtime assets");
    assert.equal((await PDFDocument.load(await exportedPdf.arrayBuffer())).getPageCount(), 1);
    const exportedEpub = await request(`/export/epub?id=${seededId}`);
    assert.equal(exportedEpub.status, 200);
    assert.ok(unzipSync(new Uint8Array(await exportedEpub.arrayBuffer()))["OEBPS/content.opf"]);
    for (const term of ["PORTABLE", "migration"]) {
      const searched = await (await request(`/api/entries?q=${term}`)).json() as { items: { id: string }[] };
      assert.ok(searched.items.some(({ id }) => id === seededId), "PostgreSQL API search must preserve case-insensitive text and tag matches");
    }
    const created = await request("/api/entries", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      url: "https://http.example/article", title: "HTTP article", content: `<article><p>${"PostgreSQL API saved content. ".repeat(40)}</p></article>`,
    }) });
    assert.equal(created.status, 201, "PostgreSQL HTTP article save must succeed");
    const saved = await created.json() as { id: string };
    const stored = await (await request(`/api/entries/${saved.id}?include=content`)).json() as { content: string };
    assert.ok(stored.content.includes("PostgreSQL API saved content"));
    assert.equal((await request(`/api/entries/${saved.id}`, { method: "DELETE" })).status, 204);
    const worker = await docker(["run", "--rm", "--network", network, ...environment, "--volume", `${volume}:/app/storage`, image, "npm", "run", "import:worker:once"]);
    assert.ok(worker.includes("Processed 0 import jobs, 0 Studio items, 0 briefings, and 0 speech plans; checked 0 feeds and 0 newsletter mailboxes."), "PostgreSQL worker did not complete its smoke");
    console.log(JSON.stringify({ provider: "postgresql", migrations: "applied", seed: "operators", rollback: "restored", search: "GIN indexed", web: "ready", worker: "ready", operators: "import-export-prune", httpExports: "pdf-and-epub", runtime: runtimeResult, imageBytes }));
  } finally {
    const cleanup = [["rm", "--force", web], ["rm", "--force", "--volumes", postgres], ["volume", "rm", volume], ["network", "rm", network]];
    if (!process.env.WALLABY_TEST_IMAGE) cleanup.push(["image", "rm", image]);
    for (const args of cleanup) {
      try { await docker(args); } catch { /* A failed setup may not create every isolated resource. */ }
    }
    await rm(directory, { recursive: true, force: true });
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "PostgreSQL acceptance failed");
  process.exitCode = 1;
});
