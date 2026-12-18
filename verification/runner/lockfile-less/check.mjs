import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectPackageManager,
  lockfileLessInstallNotice,
} from "../../../dist/runner/package-manager.js";

let base;
let plain;
let legacy;
let ignored;
let short;
let declaredNpm;
let refusal = null;

function writeRepo(name, { packageManager, workflow, gitIgnored } = {}) {
  const root = path.join(base, name);
  fs.mkdirSync(path.join(root, ".github", "workflows"), { recursive: true });
  const pkg = {
    name,
    private: true,
    version: "0.0.0",
    scripts: { test: "jest" },
    dependencies: {
      example: "^1.0.0",
    },
    devDependencies: {
      jest: "^29.7.0",
    },
    ...(packageManager === undefined ? {} : { packageManager }),
  };
  fs.writeFileSync(
    path.join(root, "package.json"),
    `${JSON.stringify(pkg, null, 2)}\n`,
  );
  if (workflow !== undefined) {
    fs.writeFileSync(
      path.join(root, ".github", "workflows", "ci.yml"),
      workflow,
    );
  }
  if (gitIgnored === true) {
    const init = spawnSync("git", ["init", "-q"], { cwd: root });
    if (init.status !== 0) throw new Error("git init failed");
    fs.writeFileSync(path.join(root, ".gitignore"), "package-lock.json\n");
  }
  return root;
}

function hasSubsequence(argv, expected) {
  outer: for (
    let start = 0;
    start <= argv.length - expected.length;
    start += 1
  ) {
    for (let index = 0; index < expected.length; index += 1) {
      if (argv[start + index] !== expected[index]) continue outer;
    }
    return true;
  }
  return false;
}

const legacyWorkflow = `name: ci
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: npm install --legacy-peer-deps
      - run: npm test
`;

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-lockfile-less-")),
  );
  plain = await detectPackageManager(writeRepo("plain"));
  legacy = await detectPackageManager(
    writeRepo("legacy", { workflow: legacyWorkflow }),
  );
  ignored = await detectPackageManager(
    writeRepo("ignored", { workflow: legacyWorkflow, gitIgnored: true }),
  );
  short = await detectPackageManager(
    writeRepo("short", {
      workflow: legacyWorkflow.replace("npm install", "npm i"),
    }),
  );
  declaredNpm = await detectPackageManager(
    writeRepo("declared-npm", { packageManager: "npm@10.9.2" }),
  );
  try {
    await detectPackageManager(
      writeRepo("declared-pnpm", { packageManager: "pnpm@9.15.9" }),
    );
  } catch (error) {
    refusal = error;
  }
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("lockfile-less: (a) plain repo is lockfile-less npm without legacy peers", () => {
  assert.ok(
    plain.kind === "npm" &&
      plain.lockfileLess?.legacyPeerDeps === false &&
      plain.lockfileLess.lockfileIgnored === false,
    `(a) expected lockfile-less npm without legacy peers: ${JSON.stringify(plain)}`,
  );
});

test("lockfile-less: (b) plain install argv carries the lockfile-less flags", () => {
  assert.ok(
    hasSubsequence(plain.install.argv, [
      "install",
      "--no-package-lock",
      "--ignore-scripts",
    ]),
    `(b) unexpected install argv: ${JSON.stringify(plain.install.argv)}`,
  );
});

test("lockfile-less: (c) dependency updates reuse the lockfile-less install", () => {
  assert.deepEqual(
    plain.install.argv,
    plain.updateLockfile.argv,
    `(c) dependency updates do not reuse the lockfile-less install: ${JSON.stringify(plain.updateLockfile.argv)}`,
  );
});

test("lockfile-less: (d) plain notice names the lockfile-less install", () => {
  assert.equal(
    lockfileLessInstallNotice(plain),
    "No lockfile in the repo; dependencies were installed with npm install --no-package-lock, as CI does.",
    `(d) unexpected plain notice: ${lockfileLessInstallNotice(plain)}`,
  );
});

test("lockfile-less: (e) CI legacy-peer-deps is picked up", () => {
  assert.ok(
    legacy.lockfileLess?.legacyPeerDeps === true,
    `(e) CI legacy-peer-deps was not picked up: ${JSON.stringify(legacy)}`,
  );
});

test("lockfile-less: (f) legacy install argv carries legacy-peer-deps", () => {
  assert.ok(
    hasSubsequence(legacy.install.argv, [
      "install",
      "--no-package-lock",
      "--ignore-scripts",
      "--legacy-peer-deps",
    ]),
    `(f) unexpected legacy install argv: ${JSON.stringify(legacy.install.argv)}`,
  );
});

test("lockfile-less: (g) legacy notice names the legacy-peer-deps install", () => {
  assert.equal(
    lockfileLessInstallNotice(legacy),
    "No lockfile in the repo; dependencies were installed with npm install --no-package-lock --legacy-peer-deps, as CI does.",
    `(g) unexpected legacy notice: ${lockfileLessInstallNotice(legacy)}`,
  );
});

test("lockfile-less: (g2) git check-ignore result is picked up", () => {
  assert.ok(
    ignored.lockfileLess?.lockfileIgnored === true,
    `(g2) git check-ignore result was not picked up: ${JSON.stringify(ignored)}`,
  );
});

test("lockfile-less: (g3) gitignored notice names the gitignored lockfile", () => {
  assert.equal(
    lockfileLessInstallNotice(ignored),
    "No lockfile in the repo (package-lock.json is gitignored); dependencies were installed with npm install --no-package-lock --legacy-peer-deps, as CI does.",
    `(g3) unexpected gitignored notice: ${lockfileLessInstallNotice(ignored)}`,
  );
});

test("lockfile-less: (h) npm i legacy-peer-deps is picked up", () => {
  assert.ok(
    short.lockfileLess?.legacyPeerDeps === true,
    `(h) npm i legacy-peer-deps was not picked up: ${JSON.stringify(short)}`,
  );
});

test("lockfile-less: (i) declared npm uses lockfile-less mode", () => {
  assert.ok(
    declaredNpm.lockfileLess !== undefined,
    `(i) npm packageManager did not use lockfile-less mode: ${JSON.stringify(declaredNpm)}`,
  );
});

test("lockfile-less: (j) pnpm without a lockfile keeps the refusal", () => {
  assert.ok(
    refusal?.reason === "unsupported-config" &&
      refusal?.message.includes("no npm, pnpm or Yarn lockfile was found"),
    `(j) pnpm without a lockfile did not keep the refusal: ${String(refusal)}`,
  );
});
