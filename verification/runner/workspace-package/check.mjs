import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertWorkspacePackage } from "../../../dist/runner/preflight.js";
import { makeExec } from "../../../dist/runner/exec.js";
import {
  captureTsConfigLoosening,
  captureTypeDiagnostics,
} from "../../../dist/verifier/shared.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ownTypescript = path.resolve(here, "../../../node_modules/typescript");
const exec = makeExec();
const env = { env: { PATH: process.env.PATH ?? "", HOME: os.tmpdir() } };
function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}
function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
}
function commitAll(repo) {
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=check",
    "-c",
    "user.email=check@example.invalid",
    "commit",
    "-qm",
    "fixture",
  ]);
}
async function refusal(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
function workspaceRepo(name) {
  const repo = path.join(base, name);
  write(
    path.join(repo, "package.json"),
    '{ "name": "root", "private": true }\n',
  );
  write(
    path.join(repo, "pnpm-workspace.yaml"),
    'packages:\n  - "packages/*"\n',
  );
  write(
    path.join(repo, "tsconfig.base.json"),
    '{ "compilerOptions": { "strict": true } }\n',
  );
  write(
    path.join(repo, "packages/lib/package.json"),
    '{ "name": "lib", "devDependencies": { "jest": "^29.7.0" } }\n',
  );
  write(
    path.join(repo, "packages/lib/tsconfig.json"),
    '{ "extends": "../../tsconfig.base.json", "include": ["src"] }\n',
  );
  write(path.join(repo, "packages/lib/src/a.test.ts"), "export const a = 1;\n");
  git(repo, ["init", "-q"]);
  commitAll(repo);
  return repo;
}
function manifestWorkspaceRepo(name, manifest, files = {}) {
  const repo = path.join(base, name);
  write(
    path.join(repo, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  for (const [file, contents] of Object.entries(files)) {
    write(path.join(repo, file), contents);
  }
  return repo;
}
let repo;
let acceptedPackage;
let badMessages;
let members;
let notMember;
let rootJest;
let noWorkspace;
let npmAccepted;
let yarnAccepted;
let yarnRcMessage;
let yarnBerryMessage;
let noLockMessage;
let npmNotMember;
let rows;
let expected;
let ts7Loosening;
let classicUnchangedLoosening;
let classicPkg;
let classicLoosening;
let base;
beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-workspace-package-")),
  );
  // 1. Package validation.
  repo = workspaceRepo("validate");
  members = ["packages/lib"];
  acceptedPackage = await assertWorkspacePackage(
    repo,
    "./packages/lib/",
    members,
  );
  badMessages = [];
  for (const bad of ["../outside", "/abs", ".", "packages/../x"]) {
    badMessages.push([
      bad,
      await refusal(assertWorkspacePackage(repo, bad, members)),
    ]);
  }
  notMember = await refusal(
    assertWorkspacePackage(repo, "packages/other", members),
  );
  write(
    path.join(repo, "package.json"),
    '{ "name": "root", "devDependencies": { "jest": "^29.7.0" } }\n',
  );
  rootJest = await refusal(
    assertWorkspacePackage(repo, "packages/lib", members),
  );
  fs.rmSync(path.join(repo, "pnpm-workspace.yaml"));
  noWorkspace = await refusal(
    assertWorkspacePackage(repo, "packages/lib", members),
  );

  const npmRepo = manifestWorkspaceRepo(
    "npm-workspace",
    { name: "root", private: true, workspaces: ["packages/*"] },
    { "package-lock.json": '{ "lockfileVersion": 3 }\n' },
  );
  npmAccepted = await assertWorkspacePackage(npmRepo, "packages/lib", members);
  npmNotMember = await refusal(
    assertWorkspacePackage(npmRepo, "packages/other", members),
  );

  const yarnRepo = manifestWorkspaceRepo(
    "yarn-workspace",
    {
      name: "root",
      private: true,
      workspaces: { packages: ["packages/*"] },
      packageManager: "yarn@1.22.21",
    },
    { "yarn.lock": "# yarn lockfile v1\n" },
  );
  yarnAccepted = await assertWorkspacePackage(
    yarnRepo,
    "packages/lib",
    members,
  );

  const yarnRcRepo = manifestWorkspaceRepo(
    "yarn-rc-workspace",
    { name: "root", private: true, workspaces: ["packages/*"] },
    { "yarn.lock": "", ".yarnrc.yml": "nodeLinker: node-modules\n" },
  );
  yarnRcMessage = await refusal(
    assertWorkspacePackage(yarnRcRepo, "packages/lib", members),
  );

  const yarnBerryRepo = manifestWorkspaceRepo(
    "yarn-berry-workspace",
    {
      name: "root",
      private: true,
      workspaces: ["packages/*"],
      packageManager: "yarn@4.1.0",
    },
    { "yarn.lock": "" },
  );
  yarnBerryMessage = await refusal(
    assertWorkspacePackage(yarnBerryRepo, "packages/lib", members),
  );

  const noLockRepo = manifestWorkspaceRepo("no-lock-workspace", {
    name: "root",
    private: true,
    workspaces: ["packages/*"],
  });
  noLockMessage = await refusal(
    assertWorkspacePackage(noLockRepo, "packages/lib", members),
  );

  // 2. TypeScript 7 shape: no compiler API, only a version export and tsc.
  const ts7 = workspaceRepo("ts7");
  const pkg = path.join(ts7, "packages/lib");
  const fakeTs = path.join(pkg, "node_modules/typescript");
  write(
    path.join(fakeTs, "package.json"),
    JSON.stringify({
      name: "typescript",
      version: "7.0.2",
      exports: { "./package.json": "./package.json", ".": "./lib/version.cjs" },
    }),
  );
  write(path.join(fakeTs, "lib/version.cjs"), 'exports.version = "7.0.2";\n');
  write(
    path.join(fakeTs, "bin/tsc"),
    [
      "const args = process.argv.slice(2);",
      "const fs = require('node:fs');",
      "if (args.includes('--listFilesOnly')) { console.log(process.cwd() + '/src/a.test.ts'); process.exit(0); }",
      "if (args.includes('--showConfig')) {",
      "  const own = JSON.parse(fs.readFileSync(args[args.indexOf('-p') + 1], 'utf8'));",
      "  console.log(JSON.stringify({ compilerOptions: { strict: true, ...(own.compilerOptions ?? {}) } }));",
      "  process.exit(0);",
      "}",
      "console.log(\"src/a.test.ts(3,5): error TS2304: Cannot find name 'expect'.\");",
      "console.log(\"src/a.test.ts(4,1): error TS2345: Argument of type 'number' is not assignable to parameter of type 'string'.\");",
      "console.log('  Type mismatch detail.');",
      "console.log('error TS5083: Cannot read file base.');",
      "process.exit(2);",
    ].join("\n"),
  );
  const captured = await captureTypeDiagnostics(pkg, exec, env);
  rows = captured.diagnostics.map(
    (row) => `${row.file}:${row.line}:${row.column}:${row.code}:${row.message}`,
  );
  expected = [
    "null:null:null:5083:[tsconfig.json] Cannot read file base.",
    "src/a.test.ts:3:5:2304:[tsconfig.json] Cannot find name 'expect'.",
    "src/a.test.ts:4:1:2345:[tsconfig.json] Argument of type 'number' is not assignable to parameter of type 'string'. Type mismatch detail.",
  ];

  write(
    path.join(pkg, "tsconfig.json"),
    '{ "extends": "../../tsconfig.base.json", "compilerOptions": { "strict": false }, "include": ["src"] }\n',
  );
  ts7Loosening = await captureTsConfigLoosening(pkg, exec, env);

  // 3. Classic API: a package config extending a config above the package.
  const classic = workspaceRepo("classic");
  classicPkg = path.join(classic, "packages/lib");
  fs.mkdirSync(path.join(classicPkg, "node_modules"), { recursive: true });
  fs.symlinkSync(
    ownTypescript,
    path.join(classicPkg, "node_modules/typescript"),
    "dir",
  );
  classicUnchangedLoosening = await captureTsConfigLoosening(
    classicPkg,
    exec,
    env,
  );
  write(
    path.join(classicPkg, "tsconfig.json"),
    '{ "extends": "../../tsconfig.base.json", "compilerOptions": { "strict": false }, "include": ["src"] }\n',
  );
  classicLoosening = await captureTsConfigLoosening(classicPkg, exec, env);
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("workspace-package: a workspace member is accepted and normalized", async () => {
  assert.equal(
    acceptedPackage,
    "packages/lib",
    "a workspace member should be accepted and normalized",
  );
});

test("workspace-package: a non-member is refused", () => {
  assert.equal(
    notMember?.includes("is not a package of the workspace"),
    true,
    `a non-member should be refused, got ${String(notMember)}`,
  );
});

test("workspace-package: a root that declares Jest is refused", () => {
  assert.equal(
    rootJest?.includes("Jest is set up at the repository root"),
    true,
    `a root that declares Jest should be refused, got ${String(rootJest)}`,
  );
});

test("workspace-package: a repository without a supported workspace is refused", () => {
  assert.equal(
    noWorkspace,
    "migrating a single package needs a pnpm, npm or Yarn v1 workspace at the repository root",
    `a repository without a supported workspace should be refused, got ${String(noWorkspace)}`,
  );
});

test("workspace-package: an npm workspace member is accepted", () => {
  assert.equal(
    npmAccepted,
    "packages/lib",
    `an npm workspace member should be accepted, got ${String(npmAccepted)}`,
  );
});

test("workspace-package: an npm workspace non-member is refused", () => {
  assert.equal(
    npmNotMember,
    "packages/other is not a package of the workspace",
    `an npm workspace non-member should be refused, got ${String(npmNotMember)}`,
  );
});

test("workspace-package: a Yarn v1 workspace member is accepted", () => {
  assert.equal(
    yarnAccepted,
    "packages/lib",
    `a Yarn v1 workspace member should be accepted, got ${String(yarnAccepted)}`,
  );
});

test("workspace-package: a Yarn workspace with .yarnrc.yml is refused as Berry", () => {
  assert.equal(
    yarnRcMessage,
    "packages of Yarn Berry workspaces are not supported yet; run it at the repository root if Jest is set up there",
    `a Yarn workspace with .yarnrc.yml should be refused as Berry, got ${String(yarnRcMessage)}`,
  );
});

test("workspace-package: a Yarn 4 workspace is refused as Berry", () => {
  assert.equal(
    yarnBerryMessage,
    "packages of Yarn Berry workspaces are not supported yet; run it at the repository root if Jest is set up there",
    `a Yarn 4 workspace should be refused as Berry, got ${String(yarnBerryMessage)}`,
  );
});

test("workspace-package: a workspaces field without a lockfile is refused", () => {
  assert.equal(
    noLockMessage,
    "migrating a single package needs a pnpm, npm or Yarn v1 workspace at the repository root",
    `a workspaces field without a lockfile should be refused, got ${String(noLockMessage)}`,
  );
});

test("workspace-package: TypeScript 7 diagnostics parse correctly", () => {
  assert.deepEqual(
    [...rows].sort(),
    expected,
    `TypeScript 7 diagnostics parsed wrong:\n${rows.join("\n")}`,
  );
});

test("workspace-package: TypeScript 7 loosening reports strict true -> false", () => {
  assert.ok(
    ts7Loosening.some((row) => row.includes("strict true -> false")),
    `TypeScript 7 loosening should report strict true -> false, got ${JSON.stringify(ts7Loosening)}`,
  );
});

test("workspace-package: an unchanged package config extending ../../tsconfig.base.json shows no loosening", async () => {
  assert.equal(
    classicUnchangedLoosening.length,
    0,
    "an unchanged package config extending ../../tsconfig.base.json should show no loosening",
  );
});

test("workspace-package: package config loosening is reported", () => {
  assert.ok(
    classicLoosening.some((row) => row.includes("strict true -> false")),
    `package config loosening should be reported, got ${JSON.stringify(classicLoosening)}`,
  );
});

test("workspace-package: a package directory outside the repository is refused", async () => {
  for (const [bad, message] of badMessages) {
    assert.equal(
      message?.includes("is not a package directory inside the repository"),
      true,
      `${bad} should be refused as an escape, got ${String(message)}`,
    );
  }
});
