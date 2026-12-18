import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";
import { checkGates } from "../../../dist/verifier/index.js";

function writeRepo(name, lockfile) {
  const work = path.join(base, name);
  fs.mkdirSync(path.join(work, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(work, "package.json"),
    `${JSON.stringify(
      {
        name: `shrinkwrap-lockfile-${name}`,
        private: true,
        version: "0.0.0",
        type: "module",
        scripts: {
          test: "jest",
        },
        devDependencies: {
          "@types/jest": "29.5.14",
          jest: "29.7.0",
          typescript: "5.5.4",
        },
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(work, "tsconfig.json"),
    `${JSON.stringify(
      { compilerOptions: { types: ["jest"], noEmit: true } },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(work, "src", "example.test.ts"),
    'test("example", () => {\n  expect(true).toBe(true);\n});\n',
  );
  fs.writeFileSync(
    path.join(work, lockfile),
    `${JSON.stringify(
      {
        name: `shrinkwrap-lockfile-${name}`,
        version: "0.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: {},
      },
      null,
      2,
    )}\n`,
  );
  return work;
}
const unusableExec = {
  run: async () => ({ code: 1, stdout: "", stderr: "", timedOut: false }),
};
async function scopeGate(repoRoot, plan, changedFiles) {
  const gates = await checkGates({
    repoRoot,
    baseline: { tests: new Map(), tsDiagnostics: [], runtimesMs: [] },
    vitest: {
      exitCode: 0,
      tests: new Map(),
      failingFiles: [],
      outputByFile: new Map(),
    },
    plan,
    changedFiles,
    agentWrites: [],
    exec: unusableExec,
    env: { env: {} },
  });
  return gates.find((gate) => gate.gate === "scope");
}
let shrinkwrapPlan;
let expectedMeta;
let scope;
let style;
let transformerPlan;
let rewrittenPackage;
let base;
beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-shrinkwrap-lockfile-")),
  );
  const shrinkwrapRepo = writeRepo("shrinkwrap", "npm-shrinkwrap.json");
  const packageLockRepo = writeRepo("package-lock", "package-lock.json");
  shrinkwrapPlan = await planMigration(shrinkwrapRepo);
  const packageLockPlan = await planMigration(packageLockRepo);
  expectedMeta = packageLockPlan.editable.meta.map((file) =>
    file === "package-lock.json" ? "npm-shrinkwrap.json" : file,
  );

  scope = await scopeGate(shrinkwrapRepo, shrinkwrapPlan, [
    "npm-shrinkwrap.json",
  ]);

  style = await import("../../../dist/runner/style.js");

  const transformerRepo = writeRepo("transformer", "npm-shrinkwrap.json");
  fs.mkdirSync(path.join(transformerRepo, "tests"), { recursive: true });
  fs.writeFileSync(
    path.join(transformerRepo, "jest.config.js"),
    'module.exports = {\n  testEnvironment: "node",\n  transform: {\n    "^.+\\\\.tsx?$": "<rootDir>/tests/custom_transformer.js",\n  },\n};\n',
  );
  fs.writeFileSync(
    path.join(transformerRepo, "tests", "custom_transformer.js"),
    "module.exports = { process: (sourceText) => ({ code: sourceText }) };\n",
  );
  fs.writeFileSync(
    path.join(transformerRepo, "npm-shrinkwrap.json"),
    '{"packages":{"node_modules/custom_transformer":{}}}\n',
  );
  transformerPlan = await planMigration(transformerRepo);

  const referenceRepo = writeRepo("reference-scan", "npm-shrinkwrap.json");
  const referencePackagePath = path.join(referenceRepo, "package.json");
  const referencePackage = JSON.parse(
    fs.readFileSync(referencePackagePath, "utf8"),
  );
  referencePackage.devDependencies["@jest/globals"] = "29.7.0";
  fs.writeFileSync(
    referencePackagePath,
    `${JSON.stringify(referencePackage, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(referenceRepo, "npm-shrinkwrap.json"),
    '{"packages":{"node_modules/@jest/globals":{}}}\n',
  );
  const referencePlan = await planMigration(referenceRepo);
  await applyDeterministic(referenceRepo, referencePlan);
  rewrittenPackage = JSON.parse(fs.readFileSync(referencePackagePath, "utf8"));
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("shrinkwrap-lockfile: (a) meta matches the package-lock substitution", () => {
  assert.deepEqual(
    shrinkwrapPlan.editable.meta,
    expectedMeta,
    `(a) expected meta ${JSON.stringify(expectedMeta)}, got ${JSON.stringify(shrinkwrapPlan.editable.meta)}`,
  );
});

test("shrinkwrap-lockfile: (b) meta includes npm-shrinkwrap.json", () => {
  assert.ok(
    shrinkwrapPlan.editable.meta.includes("npm-shrinkwrap.json"),
    `(b) npm-shrinkwrap.json is missing from meta: ${JSON.stringify(shrinkwrapPlan.editable.meta)}`,
  );
});

test("shrinkwrap-lockfile: (c) meta omits package-lock.json", () => {
  assert.ok(
    !shrinkwrapPlan.editable.meta.includes("package-lock.json"),
    `(c) package-lock.json unexpectedly appears in meta: ${JSON.stringify(shrinkwrapPlan.editable.meta)}`,
  );
});

test("shrinkwrap-lockfile: (d) the scope gate accepts npm-shrinkwrap.json", () => {
  assert.equal(
    scope?.pass,
    true,
    `(d) scope gate rejected npm-shrinkwrap.json: ${JSON.stringify(scope)}`,
  );
});

test("shrinkwrap-lockfile: (e) the scope detail reports one planned file", () => {
  assert.equal(
    scope?.detail,
    "1 changed files inside plan",
    `(e) unexpected scope detail: ${JSON.stringify(scope)}`,
  );
});

test("shrinkwrap-lockfile: (f) isLockfileOrSnapshot is exported for verification", () => {
  assert.equal(
    typeof style.isLockfileOrSnapshot,
    "function",
    "(f) isLockfileOrSnapshot is not exported for verification",
  );
});

test("shrinkwrap-lockfile: (g) isLockfileOrSnapshot accepts npm-shrinkwrap.json", () => {
  assert.equal(
    style.isLockfileOrSnapshot?.("npm-shrinkwrap.json"),
    true,
    "(g) isLockfileOrSnapshot rejected npm-shrinkwrap.json",
  );
});

test("shrinkwrap-lockfile: (h) the transform plan is preserved", () => {
  assert.equal(
    transformerPlan.jestTransformFiles?.includes("tests/custom_transformer.js"),
    true,
    `(h) transform plan changed: ${JSON.stringify(transformerPlan.jestTransformFiles)}`,
  );
});

test("shrinkwrap-lockfile: (i) @jest/globals is removed despite a lockfile-only reference", () => {
  assert.equal(
    rewrittenPackage.devDependencies["@jest/globals"],
    undefined,
    `(i) @jest/globals was kept by a lockfile-only reference: ${JSON.stringify(rewrittenPackage.devDependencies)}`,
  );
});
