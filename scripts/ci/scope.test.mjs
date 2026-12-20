import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("./scope.sh", import.meta.url));
const none = { full: "false", web: "false", extension: "false", android: "false", ios: "false" };
const platforms = { ...none, web: "true", extension: "true", android: "true", ios: "true" };
const full = { ...platforms, full: "true" };

function scope(t, files, overrides = {}, prepare = () => {}) {
  const cwd = mkdtempSync(join(tmpdir(), "wallaby-ci-scope-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const write = (file) => {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "changed\n");
  };
  git("init", "--quiet");
  git("config", "user.name", "CI scope test");
  git("config", "user.email", "ci-scope@example.invalid");
  write("baseline");
  git("add", ".");
  git("commit", "--quiet", "-m", "baseline");
  const base = git("rev-parse", "HEAD");
  prepare({ git, write });
  files.forEach(write);
  git("add", ".");
  git("commit", "--quiet", "--allow-empty", "-m", "change");
  const output = join(cwd, "output");
  execFileSync("bash", [script], {
    cwd,
    env: { ...process.env, EVENT: "push", BASE_REF: "", BASE_SHA: "", BEFORE: base, ...overrides, GITHUB_OUTPUT: output },
  });
  return Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => line.split("=")));
}

test("independent workflows and Dependabot configuration need no application jobs", (t) => {
  assert.deepEqual(scope(t, [
    ".github/dependabot.yml",
    ...["release", "deploy-vm", "android-release", "ios-release", "ios-screenshots", "pr-title"]
      .map((name) => `.github/workflows/${name}.yml`),
  ]), none);
});

test("CI workflow, scope logic, and unknown GitHub changes remain conservative", (t) => {
  for (const file of [".github/workflows/ci.yml", "scripts/ci/scope.sh", ".github/workflows/new.yml"]) {
    assert.deepEqual(scope(t, [file]), platforms);
  }
});

test("application paths keep their platform scopes", (t) => {
  for (const [file, affected] of [
    ["apps/web/app/page.tsx", { web: "true" }],
    ["apps/extension/src/background.ts", { extension: "true" }],
    ["apps/mobile/android/build.gradle.kts", { android: "true" }],
    ["apps/mobile/ios/project.yml", { ios: "true" }],
    ["apps/mobile/shared/build.gradle.kts", { android: "true", ios: "true" }],
  ]) {
    assert.deepEqual(scope(t, [file]), { ...none, ...affected });
  }
});

test("mixed workflow and application changes still test the application", (t) => {
  assert.deepEqual(scope(t, [".github/workflows/deploy-vm.yml", "apps/mobile/ios/project.yml"]), { ...none, ios: "true" });
});

test("shared dependency changes still test all platforms", (t) => {
  assert.deepEqual(scope(t, ["package-lock.json"]), platforms);
});

test("shared source changes test both server and browser companion consumers", (t) => {
  assert.deepEqual(scope(t, ["packages/shared/src/entry-url.ts"]), { ...none, web: "true", extension: "true" });
});

test("docs-only changes need no application jobs", (t) => {
  assert.deepEqual(scope(t, ["docs/guide.txt", "README.md"]), none);
});

test("main pull requests and manual runs always test everything", (t) => {
  assert.deepEqual(scope(t, [".github/workflows/deploy-vm.yml"], { EVENT: "pull_request", BASE_REF: "main" }), full);
  assert.deepEqual(scope(t, [], { EVENT: "workflow_dispatch" }), full);
});

test("missing and invalid base commits fall back to full CI", (t) => {
  for (const BEFORE of ["", "0000000000000000000000000000000000000000", "not-a-commit"]) {
    assert.deepEqual(scope(t, [], { BEFORE }), full);
  }
});

test("pull requests compare with the merge base, not unrelated changes on the target", (t) => {
  const files = [".github/workflows/deploy-vm.yml"];
  const overrides = { EVENT: "pull_request", BASE_REF: "dev" };
  const result = scope(t, files, overrides, ({ git, write }) => {
    git("checkout", "--quiet", "-b", "target");
    write("apps/mobile/ios/project.yml");
    git("add", ".");
    git("commit", "--quiet", "-m", "unrelated target change");
    overrides.BASE_SHA = git("rev-parse", "HEAD");
    git("checkout", "--quiet", "-b", "feature", "HEAD~1");
  });
  assert.deepEqual(result, none);
});

test("moving an application file into docs still tests its former platform", (t) => {
  const overrides = {};
  const result = scope(t, [], overrides, ({ git, write }) => {
    write("apps/mobile/ios/project.yml");
    git("add", ".");
    git("commit", "--quiet", "-m", "add iOS file");
    overrides.BEFORE = git("rev-parse", "HEAD");
    git("mv", "apps/mobile/ios/project.yml", "renamed.md");
  });
  assert.deepEqual(result, { ...none, ios: "true" });
});
