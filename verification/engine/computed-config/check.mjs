import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  planMigration,
  applyDeterministic,
} from "../../../dist/engine/index.js";

function writeRepo(name, configSource, helper = false) {
  const root = path.join(base, name);
  fs.mkdirSync(path.join(root, "src", "__tests__"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src", "__tests__", "example.test.ts"),
    "test('x', () => expect(1).toBe(1));\n",
  );
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { noEmit: true, baseUrl: ".", paths: { "@src/*": ["src/*"], "@utils/*": ["src/utils/*"] } } }, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(root, "package.json"),
    `${JSON.stringify({ name, private: true, version: "0.0.0", scripts: { test: "jest" }, devDependencies: { jest: "29.7.0", typescript: "5.5.4" } }, null, 2)}\n`,
  );
  if (helper) {
    fs.writeFileSync(
      path.join(root, "config-helper.js"),
      "exports.pathsToMapper = (paths) => Object.fromEntries(Object.keys(paths).map((key) => [`^${key.replace('*', '(.*)')}$`, `<rootDir>/${paths[key][0].replace('*', '$1')}`]));\n",
    );
  }
  fs.writeFileSync(path.join(root, "jest.config.js"), configSource);
  return root;
}

const positiveConfig = `const { pathsToMapper } = require('./config-helper');\nconst { compilerOptions } = require('./tsconfig.json');\nmodule.exports = {\n  testEnvironment: 'node',\n  moduleNameMapper: pathsToMapper(compilerOptions.paths),\n};\n`;
const coexistConfig = `const { pathsToMapper } = require('./config-helper');\nconst { compilerOptions } = require('./tsconfig.json');\nmodule.exports = {\n  testEnvironment: 'node',\n  testPathIgnorePatterns: ['/node_modules/', '/e2e/'],\n  moduleNameMapper: pathsToMapper(compilerOptions.paths),\n};\n`;

let base;
let positive;
let plan;
let result;
let vitest;
let negative;
let coexist;
let coexistTentative;
let coexistResult;
let coexistVitest;
let coexistPackageJson;
let coexistE2eSource;

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-computed-config-")),
  );

  positive = writeRepo("positive", positiveConfig, true);
  plan = await planMigration(positive);
  execFileSync(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--silent"],
    { cwd: positive, stdio: "pipe" },
  );
  result = await applyDeterministic(positive, plan);
  vitest = fs.readFileSync(path.join(positive, "vitest.config.mjs"), "utf8");

  coexist = writeRepo("coexist", coexistConfig, true);
  const coexistPackagePath = path.join(coexist, "package.json");
  const coexistPackageInput = JSON.parse(
    fs.readFileSync(coexistPackagePath, "utf8"),
  );
  coexistPackageInput.scripts["test:e2e"] = "jest --config e2e/jest.config.ts";
  fs.writeFileSync(
    coexistPackagePath,
    `${JSON.stringify(coexistPackageInput, null, 2)}\n`,
  );
  fs.mkdirSync(path.join(coexist, "e2e", "order"), { recursive: true });
  fs.writeFileSync(
    path.join(coexist, "e2e", "jest.config.ts"),
    "import jestConfig from '../jest.config';\n\nexport default {\n  ...jestConfig,\n  rootDir: '../',\n  testPathIgnorePatterns: ['src'],\n};\n",
  );
  fs.writeFileSync(
    path.join(coexist, "e2e", "order", "create.spec.ts"),
    "test('e2e', () => expect(1).toBe(1));\n",
  );
  fs.symlinkSync(
    path.join(positive, "node_modules"),
    path.join(coexist, "node_modules"),
    "dir",
  );
  coexistTentative = await planMigration(coexist);
  coexistResult = await applyDeterministic(coexist, coexistTentative);
  coexistVitest = fs.readFileSync(
    path.join(coexist, "vitest.config.mjs"),
    "utf8",
  );
  coexistPackageJson = JSON.parse(fs.readFileSync(coexistPackagePath, "utf8"));
  coexistE2eSource = fs.readFileSync(
    path.join(coexist, "e2e", "order", "create.spec.ts"),
    "utf8",
  );

  negative = writeRepo(
    "negative",
    "module.exports = { testEnvironment: 'node', setupFiles: [function setup() {}] };\n",
  );
  fs.symlinkSync(
    path.join(positive, "node_modules"),
    path.join(negative, "node_modules"),
    "dir",
  );
});

test("computed-config: positive config produces a tentative computed plan", () => {
  assert.equal(
    plan.computedJestConfig,
    "jest.config.js",
    `positive: expected tentative computed plan, got ${String(plan.computedJestConfig)}`,
  );
});

test("computed-config: positive migration emits the computed-config notice", () => {
  assert.ok(
    result.notices.includes(
      "Jest config jest.config.js is computed at runtime; its evaluated values were written into vitest.config.mjs.",
    ),
    "positive: missing computed-config notice",
  );
});

test("computed-config: positive migration writes the @src mapper", () => {
  assert.ok(
    vitest.includes('"@src": path.resolve(import.meta.dirname, "src")'),
    "positive: @src mapper missing",
  );
});

test("computed-config: positive migration writes the @utils mapper", () => {
  assert.ok(
    vitest.includes('"@utils": path.resolve(import.meta.dirname, "src/utils")'),
    "positive: @utils mapper missing",
  );
});

test("computed-config: positive migration removes the Jest config", () => {
  assert.ok(
    !fs.existsSync(path.join(positive, "jest.config.js")),
    "positive: Jest config was not removed",
  );
});

test("computed-config: computed coexist plan keeps the tentative computed config", () => {
  assert.equal(coexistTentative.computedJestConfig, "jest.config.js");
});

test("computed-config: computed coexist plan keeps the secondary Jest suite", () => {
  assert.equal(coexistTentative.jestCoexist?.secondaryScript, "test:e2e");
});

test("computed-config: coexist migration emits the computed-config notice", () => {
  assert.ok(
    coexistResult.notices.includes(
      "Jest config jest.config.js is computed at runtime; its evaluated values were written into vitest.config.mjs.",
    ),
  );
});

test("computed-config: coexist migration emits the coexist notice", () => {
  assert.ok(
    coexistResult.notices.includes(
      "Coexist mode: test:e2e (jest --config e2e/jest.config.ts) stays on Jest; Jest packages and jest.config.js are kept; the old test command is kept as test:jest.",
    ),
  );
});

test("computed-config: coexist migration makes the primary test script run Vitest", () => {
  assert.equal(coexistPackageJson.scripts.test, "vitest run");
});

test("computed-config: coexist migration keeps the old primary command as test:jest", () => {
  assert.equal(coexistPackageJson.scripts["test:jest"], "jest");
});

test("computed-config: coexist migration leaves the secondary e2e script unchanged", () => {
  assert.equal(
    coexistPackageJson.scripts["test:e2e"],
    "jest --config e2e/jest.config.ts",
  );
});

test("computed-config: coexist migration keeps the Jest package", () => {
  assert.notEqual(coexistPackageJson.devDependencies.jest, undefined);
});

test("computed-config: coexist migration adds the Vitest package", () => {
  assert.notEqual(coexistPackageJson.devDependencies.vitest, undefined);
});

test("computed-config: coexist migration keeps the computed Jest config for Jest", () => {
  assert.ok(fs.existsSync(path.join(coexist, "jest.config.js")));
});

test("computed-config: coexist migration excludes e2e files from the Vitest config", () => {
  assert.ok(coexistVitest.includes('"**/e2e/**"'));
});

test("computed-config: coexist migration leaves the secondary e2e test file unchanged", () => {
  assert.equal(coexistE2eSource, "test('e2e', () => expect(1).toBe(1));\n");
});

test("computed-config: function-valued config refuses with the evaluated-value path", async () => {
  let message = null;
  try {
    const negativePlan = await planMigration(negative);
    await applyDeterministic(negative, negativePlan);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  if (message === null) {
    throw new Error("negative: function config was not refused");
  }
  assert.ok(
    message.includes("evaluated to a non-JSON value at setupFiles.0"),
    `negative: unexpected refusal ${message}`,
  );
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});
