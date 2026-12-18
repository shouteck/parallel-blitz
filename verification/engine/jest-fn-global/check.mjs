import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";
import {
  JEST_FN_GLOBAL_FILE,
  jestFnGlobalFile,
} from "../../../dist/engine/internal/jest-fn-global.js";
import { TESTING_LIBRARY_TIMERS_FILE } from "../../../dist/engine/internal/testing-library-timers.js";

const assertBefore = (text, before, after, label) => {
  const beforeIndex = text.indexOf(before);
  const afterIndex = text.indexOf(after);
  test("jest-fn-global: case 1 produces the expected migration behavior", () => {
    assert.ok(beforeIndex !== -1, `${label} is missing ${before}:\n${text}`);
  });
  test("jest-fn-global: case 2 produces the expected migration behavior", () => {
    assert.ok(afterIndex !== -1, `${label} is missing ${after}:\n${text}`);
  });
  test("jest-fn-global: case 3 produces the expected migration behavior", () => {
    assert.ok(
      beforeIndex !== -1 && afterIndex !== -1 && beforeIndex < afterIndex,
      `${label} has ${before} after ${after}:\n${text}`,
    );
  });
};

const expectedShim = `import { vi } from "vitest";

globalThis.jest ??= {};
globalThis.jest.fn ??= (implementation) =>
  implementation === undefined
    ? vi.fn()
    : vi.fn().mockImplementation(implementation);
`;
const defaultTestSource = `test("works", () => {
  expect(1).toBe(1);
});
`;
const timerTestSource = `test("uses fake timers", () => {
  jest.useFakeTimers();
  expect(setTimeout).toBeDefined();
});
`;
const jestFnOnlyEntry = `jest.fn();
jest.fn();
jest.fn();
`;

const tempRoot = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-jest-fn-global-")),
);
let repoIndex = 0;

function writePackage(
  repo,
  packageName = "jest-fn-only",
  entrySource = jestFnOnlyEntry,
) {
  const packageRoot = path.join(repo, "node_modules", packageName);
  fs.mkdirSync(path.join(packageRoot, "dist"), { recursive: true });
  fs.writeFileSync(
    path.join(packageRoot, "package.json"),
    `${JSON.stringify(
      {
        name: packageName,
        version: "1.0.0",
        main: "dist/setup.js",
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(path.join(packageRoot, "dist", "setup.js"), entrySource);
}

function writeRepo({
  setupSpecifier = "jest-fn-only",
  setupKey = "setupFiles",
  includePackage = true,
  packageName = "jest-fn-only",
  entrySource = jestFnOnlyEntry,
  testSource = defaultTestSource,
  testingLibrary = false,
  extraFiles = {},
} = {}) {
  repoIndex += 1;
  const repo = path.join(tempRoot, `case-${repoIndex}`);
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  const packageJson = {
    name: `jest-fn-global-${repoIndex}`,
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: { test: "jest" },
    devDependencies: {
      ...(testingLibrary ? { "@testing-library/react": "16.1.0" } : {}),
      jest: "29.7.0",
      typescript: "6.0.3",
    },
  };
  fs.writeFileSync(
    path.join(repo, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(repo, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }, null, 2)}\n`,
  );
  const jestConfig = {
    testEnvironment: "node",
    [setupKey]: [setupSpecifier],
  };
  fs.writeFileSync(
    path.join(repo, "jest.config.js"),
    `export default ${JSON.stringify(jestConfig, null, 2)};\n`,
  );
  fs.writeFileSync(path.join(repo, "src", "example.test.ts"), testSource);
  if (includePackage) {
    writePackage(repo, packageName, entrySource);
  }
  for (const [relative, contents] of Object.entries(extraFiles)) {
    const absolute = path.join(repo, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents);
  }
  return repo;
}

function treeSnapshot(root) {
  const entries = [];
  const walk = (directory, relative) => {
    const children = fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => (left.name < right.name ? -1 : 1));
    for (const child of children) {
      const childRelative =
        relative === "" ? child.name : `${relative}/${child.name}`;
      const absolute = path.join(directory, child.name);
      if (child.isDirectory()) {
        entries.push(`${childRelative}/`);
        walk(absolute, childRelative);
      } else if (child.isFile()) {
        entries.push(`${childRelative}\n${fs.readFileSync(absolute, "utf8")}`);
      }
    }
  };
  walk(root, "");
  return entries.join("\n---\n");
}

async function expectNoShim(label, options) {
  const repo = writeRepo(options);
  const plan = await planMigration(repo);
  test("jest-fn-global: case 4 produces the expected migration behavior", () => {
    assert.ok(
      !plan.editable.config.includes(JEST_FN_GLOBAL_FILE),
      `${label}: shim unexpectedly planned in ${JSON.stringify(plan.editable.config)}`,
    );
  });
  await applyDeterministic(repo, plan);
  test("jest-fn-global: case 5 produces the expected migration behavior", () => {
    assert.ok(
      !fs.existsSync(path.join(repo, JEST_FN_GLOBAL_FILE)),
      `${label}: shim file was emitted`,
    );
  });
}

try {
  test("jest-fn-global: case 6 produces the expected migration behavior", () => {
    assert.ok(
      jestFnGlobalFile() === expectedShim,
      `shim content differs:\n${JSON.stringify(jestFnGlobalFile())}`,
    );
  });
  const positiveRepo = writeRepo();
  const positivePlan = await planMigration(positiveRepo);
  test("jest-fn-global: case 7 produces the expected migration behavior", () => {
    assert.ok(
      positivePlan.editable.config.includes(JEST_FN_GLOBAL_FILE),
      `only jest.fn: shim missing from config plan ${JSON.stringify(positivePlan.editable.config)}`,
    );
  });
  await applyDeterministic(positiveRepo, positivePlan);
  const shimPath = path.join(positiveRepo, JEST_FN_GLOBAL_FILE);
  test("jest-fn-global: case 8 produces the expected migration behavior", () => {
    assert.ok(
      fs.existsSync(shimPath),
      "only jest.fn: shim file was not emitted",
    );
  });
  test("jest-fn-global: case 9 produces the expected migration behavior", () => {
    assert.ok(
      fs.existsSync(shimPath) &&
        fs.readFileSync(shimPath, "utf8") === expectedShim,
      `only jest.fn: shim file content differs:\n${fs.existsSync(shimPath) ? fs.readFileSync(shimPath, "utf8") : "<missing>"}`,
    );
  });
  const positiveConfig = fs.readFileSync(
    path.join(positiveRepo, "vitest.config.mjs"),
    "utf8",
  );
  assertBefore(
    positiveConfig,
    `"${JEST_FN_GLOBAL_FILE}"`,
    '"jest-fn-only"',
    "only jest.fn setupFiles order",
  );
  const firstTree = treeSnapshot(positiveRepo);
  await applyDeterministic(positiveRepo, positivePlan);
  test("jest-fn-global: case 10 produces the expected migration behavior", () => {
    assert.ok(
      treeSnapshot(positiveRepo) === firstTree,
      "idempotence: applying deterministic migration twice changed the tree",
    );
  });
  await expectNoShim("jest.spyOn also used", {
    entrySource: `jest.fn();
jest.spyOn(globalThis, "x");
`,
  });
  await expectNoShim("relative require in package entry", {
    entrySource: `jest.fn();
require("./other.js");
`,
  });
  await expectNoShim("relative setup file", {
    setupSpecifier: "./setup.js",
    extraFiles: {
      "setup.js": "jest.fn();\n",
    },
  });
  const unresolvableRepo = writeRepo({
    setupSpecifier: "missing-jest-fn-package",
    includePackage: false,
  });
  const unresolvablePlan = await planMigration(unresolvableRepo);
  test("jest-fn-global: case 11 produces the expected migration behavior", () => {
    assert.ok(
      unresolvablePlan.editable.config.includes(JEST_FN_GLOBAL_FILE),
      `unresolvable package: shim missing from tentative config plan ${JSON.stringify(unresolvablePlan.editable.config)}`,
    );
  });
  await applyDeterministic(unresolvableRepo, unresolvablePlan);
  test("jest-fn-global: case 12 produces the expected migration behavior", () => {
    assert.ok(
      !fs.existsSync(path.join(unresolvableRepo, JEST_FN_GLOBAL_FILE)),
      "unresolvable package: shim file was emitted",
    );
  });
  const unresolvableConfig = fs.readFileSync(
    path.join(unresolvableRepo, "vitest.config.mjs"),
    "utf8",
  );
  test("jest-fn-global: case 13 produces the expected migration behavior", () => {
    assert.ok(
      !unresolvableConfig.includes(JEST_FN_GLOBAL_FILE),
      `unresolvable package: shim listed in vitest.config.mjs:\n${unresolvableConfig}`,
    );
  });
  const freshCloneRepo = writeRepo({ includePackage: false });
  const freshClonePlan = await planMigration(freshCloneRepo);
  test("jest-fn-global: case 14 produces the expected migration behavior", () => {
    assert.ok(
      freshClonePlan.editable.config.includes(JEST_FN_GLOBAL_FILE),
      `fresh clone: shim missing from tentative config plan ${JSON.stringify(freshClonePlan.editable.config)}`,
    );
  });
  writePackage(freshCloneRepo);
  await applyDeterministic(freshCloneRepo, freshClonePlan);
  test("jest-fn-global: case 15 produces the expected migration behavior", () => {
    assert.ok(
      fs.existsSync(path.join(freshCloneRepo, JEST_FN_GLOBAL_FILE)),
      "fresh clone: shim file was not emitted after install",
    );
  });
  const freshCloneConfig = fs.readFileSync(
    path.join(freshCloneRepo, "vitest.config.mjs"),
    "utf8",
  );
  assertBefore(
    freshCloneConfig,
    `"${JEST_FN_GLOBAL_FILE}"`,
    '"jest-fn-only"',
    "fresh clone setupFiles order",
  );

  const notNeededRepo = writeRepo({ includePackage: false });
  const notNeededPlan = await planMigration(notNeededRepo);
  test("jest-fn-global: case 16 produces the expected migration behavior", () => {
    assert.ok(
      notNeededPlan.editable.config.includes(JEST_FN_GLOBAL_FILE),
      `planned but not needed: shim missing from tentative config plan ${JSON.stringify(notNeededPlan.editable.config)}`,
    );
  });
  writePackage(
    notNeededRepo,
    "jest-fn-only",
    `jest.fn();
jest.spyOn(globalThis, "x");
`,
  );
  await applyDeterministic(notNeededRepo, notNeededPlan);
  test("jest-fn-global: case 17 produces the expected migration behavior", () => {
    assert.ok(
      !fs.existsSync(path.join(notNeededRepo, JEST_FN_GLOBAL_FILE)),
      "planned but not needed: shim file was emitted",
    );
  });
  const notNeededConfig = fs.readFileSync(
    path.join(notNeededRepo, "vitest.config.mjs"),
    "utf8",
  );
  test("jest-fn-global: case 18 produces the expected migration behavior", () => {
    assert.ok(
      !notNeededConfig.includes(JEST_FN_GLOBAL_FILE),
      `planned but not needed: shim listed in vitest.config.mjs:\n${notNeededConfig}`,
    );
  });
  const runtimeRepo = path.join(tempRoot, "runtime-reset-semantics");
  fs.mkdirSync(runtimeRepo, { recursive: true });
  fs.writeFileSync(
    path.join(runtimeRepo, "package.json"),
    '{"name":"jest-fn-reset-semantics","private":true,"type":"module"}\n',
  );
  fs.writeFileSync(
    path.join(runtimeRepo, JEST_FN_GLOBAL_FILE),
    jestFnGlobalFile(),
  );
  fs.writeFileSync(
    path.join(runtimeRepo, "setup-module.js"),
    'globalThis.m = jest.fn((k) => "T<" + k + ">");\n',
  );
  fs.writeFileSync(
    path.join(runtimeRepo, "reset-semantics.test.mjs"),
    `import { expect, test, vi } from "vitest";

test("jest.fn reset semantics", () => {
  expect(globalThis.m("a")).toBe("T<a>");
  vi.resetAllMocks();
  expect(globalThis.m("a")).toBeUndefined();

  const clearOnly = globalThis.jest.fn((k) => "U<" + k + ">");
  vi.clearAllMocks();
  expect(clearOnly("b")).toBe("U<b>");
});
`,
  );
  fs.writeFileSync(
    path.join(runtimeRepo, "vitest.config.mjs"),
    `export default {
  test: {
    setupFiles: ["./${JEST_FN_GLOBAL_FILE}", "./setup-module.js"],
  },
};
`,
  );
  const install = spawnSync("pnpm", ["add", "--save-dev", "vitest@4.1.12"], {
    cwd: runtimeRepo,
    encoding: "utf8",
    env: { ...process.env, CI: "true" },
  });
  test("jest-fn-global: case 19 produces the expected migration behavior", () => {
    assert.ok(
      install.status === 0,
      `runtime case: pnpm install failed (${install.status}):
${install.stdout}
${install.stderr}`,
    );
  });
  const runtime =
    install.status === 0
      ? spawnSync(
          path.join(runtimeRepo, "node_modules", ".bin", "vitest"),
          ["run", "--root", runtimeRepo],
          { cwd: runtimeRepo, encoding: "utf8" },
        )
      : null;
  test("jest-fn-global: case 20 produces the expected migration behavior", () => {
    assert.ok(
      runtime?.status === 0,
      `runtime case: vitest failed (${runtime?.status}):
${runtime?.stdout}
${runtime?.stderr}`,
    );
  });
  const hyphenatedTextRepo = writeRepo({
    entrySource: `jest.fn();
globalThis[Symbol.for("jest-webextension-mock")] = {};
`,
  });
  const hyphenatedTextPlan = await planMigration(hyphenatedTextRepo);
  test("jest-fn-global: case 21 produces the expected migration behavior", () => {
    assert.ok(
      hyphenatedTextPlan.editable.config.includes(JEST_FN_GLOBAL_FILE),
      `hyphenated package text: shim missing from config plan ${JSON.stringify(hyphenatedTextPlan.editable.config)}`,
    );
  });
  const afterEnvRepo = writeRepo({ setupKey: "setupFilesAfterEnv" });
  const afterEnvPlan = await planMigration(afterEnvRepo);
  test("jest-fn-global: case 22 produces the expected migration behavior", () => {
    assert.ok(
      afterEnvPlan.editable.config.includes(JEST_FN_GLOBAL_FILE),
      `setupFilesAfterEnv: shim missing from config plan ${JSON.stringify(afterEnvPlan.editable.config)}`,
    );
  });
  const combinedRepo = writeRepo({
    testingLibrary: true,
    testSource: timerTestSource,
  });
  const combinedPlan = await planMigration(combinedRepo);
  test("jest-fn-global: case 23 produces the expected migration behavior", () => {
    assert.ok(
      combinedPlan.editable.config.includes(TESTING_LIBRARY_TIMERS_FILE),
      `combined shims: timers shim missing from config plan ${JSON.stringify(combinedPlan.editable.config)}`,
    );
  });
  test("jest-fn-global: case 24 produces the expected migration behavior", () => {
    assert.ok(
      combinedPlan.editable.config.includes(JEST_FN_GLOBAL_FILE),
      `combined shims: jest.fn shim missing from config plan ${JSON.stringify(combinedPlan.editable.config)}`,
    );
  });
  await applyDeterministic(combinedRepo, combinedPlan);
  test("jest-fn-global: case 25 produces the expected migration behavior", () => {
    assert.ok(
      fs.existsSync(path.join(combinedRepo, TESTING_LIBRARY_TIMERS_FILE)),
      "combined shims: timers shim file was not emitted",
    );
  });
  test("jest-fn-global: case 26 produces the expected migration behavior", () => {
    assert.ok(
      fs.existsSync(path.join(combinedRepo, JEST_FN_GLOBAL_FILE)),
      "combined shims: jest.fn shim file was not emitted",
    );
  });
  const combinedConfig = fs.readFileSync(
    path.join(combinedRepo, "vitest.config.mjs"),
    "utf8",
  );
  assertBefore(
    combinedConfig,
    `"${TESTING_LIBRARY_TIMERS_FILE}"`,
    `"${JEST_FN_GLOBAL_FILE}"`,
    "combined setupFiles order",
  );
  assertBefore(
    combinedConfig,
    `"${JEST_FN_GLOBAL_FILE}"`,
    '"jest-fn-only"',
    "combined package setupFiles order",
  );
} catch (error) {
  console.error(
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  process.exitCode = 1;
}
