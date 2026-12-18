import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  applyDeterministic,
  planMigration,
  planWorkspaceConfigGeneration,
  writeWorkspaceConfigGenerationPlan,
} from "../../dist/engine/index.js";

const fixturesRoot = path.dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);

async function listFiles(root) {
  const out = [];
  async function walk(directory, relative) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const childRelative =
        relative === "" ? entry.name : `${relative}/${entry.name}`;
      const childPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(childPath, childRelative);
      } else if (entry.isFile()) {
        out.push(childRelative);
      }
    }
  }
  await walk(root, "");
  return out.sort();
}

async function snapshotTree(root) {
  const entries = new Map();
  for (const relative of await listFiles(root)) {
    entries.set(relative, await fs.readFile(path.join(root, relative)));
  }
  return entries;
}

function diffTrees(actual, expected) {
  const diffs = [];
  for (const key of [...actual.keys(), ...expected.keys()].sort()) {
    if (!actual.has(key)) {
      diffs.push(`missing actual file ${key}`);
    } else if (!expected.has(key)) {
      diffs.push(`unexpected actual file ${key}`);
    } else if (!actual.get(key).equals(expected.get(key))) {
      diffs.push(`content mismatch ${key}`);
    }
  }
  return diffs;
}

async function readPlanOptions(fixtureRoot) {
  const optionsPath = path.join(fixtureRoot, "plan-options.json");
  const text = await fs.readFile(optionsPath, "utf8").catch((error) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  if (text === null) return undefined;
  const options = JSON.parse(text);
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new Error(`${optionsPath} must contain a JSON object`);
  }
  return options;
}

async function writeMismatchFiles(directory, actual, expected) {
  await fs.rm(directory, { recursive: true, force: true });
  for (const [kind, tree] of [
    ["actual", actual],
    ["expected", expected],
  ]) {
    for (const [relative, contents] of tree) {
      const target = path.join(directory, kind, relative);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, contents);
    }
  }
}

const fixtureNames = (await fs.readdir(fixturesRoot, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory() && entry.name.startsWith("f"))
  .map((entry) => entry.name)
  .sort();

if (fixtureNames.length === 0) {
  console.error(`no fixtures found in ${fixturesRoot}`);
  process.exit(1);
}

// --fail-fast stops at the first failing fixture (rule-mutation only needs to
// know whether any fixture fails).
const failFast = process.argv.includes("--fail-fast");
// --update writes the engine's output into expected-output/ for fixtures whose
// output differs (or that have no expected-output yet). Review the diff.
const update = process.argv.includes("--update");
let failures = 0;
for (const fixtureName of fixtureNames) {
  const fixtureRoot = path.join(fixturesRoot, fixtureName);
  const inputRoot = path.join(fixtureRoot, "input");
  const expectedRoot = path.join(fixtureRoot, "expected-output");
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), `parallel-blitz-${fixtureName}-`),
  );
  try {
    await fs.cp(inputRoot, tempRoot, { recursive: true });
    const planOptions = await readPlanOptions(fixtureRoot);
    const workspace = planOptions?.workspace === true;
    const plan = workspace
      ? await planWorkspaceConfigGeneration(tempRoot, {
          filter: planOptions?.filter,
        })
      : await planMigration(tempRoot, planOptions);
    const first = workspace
      ? await writeWorkspaceConfigGenerationPlan(plan)
      : await applyDeterministic(tempRoot, plan);
    const actualFirst = await snapshotTree(tempRoot);
    const hasExpected = await fs.access(expectedRoot).then(
      () => true,
      () => false,
    );
    const expected =
      update && !hasExpected ? new Map() : await snapshotTree(expectedRoot);
    const second = workspace
      ? await writeWorkspaceConfigGenerationPlan(plan)
      : await applyDeterministic(tempRoot, plan);
    const actualSecond = await snapshotTree(tempRoot);
    const outputDiffs = diffTrees(actualFirst, expected);
    const idempotenceDiffs = diffTrees(actualSecond, actualFirst);
    const diffs = [
      ...outputDiffs,
      ...idempotenceDiffs.map((diff) => `idempotence: ${diff}`),
    ];
    const firstDetail = workspace
      ? `changed=${first.changed.length}`
      : `codemod=${first.codemod.join(",")} pattern=${first.pattern.join(",")} needsRepair=${first.needsRepair.join(",")}`;
    const secondDetail = workspace
      ? `secondChanged=${second.changed.length}`
      : `secondCodemod=${second.codemod.join(",")}`;
    const passDetail = workspace
      ? firstDetail
      : `codemod=${first.codemod.length} pattern=${first.pattern.length} needsRepair=${first.needsRepair.length}`;
    if (update && outputDiffs.length > 0 && idempotenceDiffs.length === 0) {
      await fs.rm(expectedRoot, { recursive: true, force: true });
      for (const [relative, contents] of actualFirst) {
        const target = path.join(expectedRoot, relative);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, contents);
      }
      await fs.rm(path.join(fixtureRoot, ".mismatch"), {
        recursive: true,
        force: true,
      });
      console.log(`${fixtureName}: UPDATED expected-output`);
    } else if (diffs.length > 0) {
      failures += 1;
      const mismatchDir = path.join(fixtureRoot, ".mismatch");
      await writeMismatchFiles(mismatchDir, actualFirst, expected);
      console.error(`${fixtureName}: FAIL`);
      for (const diff of diffs) {
        console.error(`  ${diff}`);
      }
      console.error(`  inspect ${mismatchDir}`);
      console.error(`  ${firstDetail} ${secondDetail}`);
    } else {
      await fs.rm(path.join(fixtureRoot, ".mismatch"), {
        recursive: true,
        force: true,
      });
      console.log(`${fixtureName}: PASS ${passDetail}`);
    }
  } catch (error) {
    failures += 1;
    console.error(
      `${fixtureName}: ERROR ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
  if (failFast && failures > 0) break;
}
if (failFast && failures > 0) {
  console.error(`${failures} fixture(s) failed`);
  process.exit(1);
}

async function verifyRootDirConfigSmoke() {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "parallel-blitz-rootdir-smoke-"),
  );
  try {
    await fs.mkdir(path.join(tempRoot, "src"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "package.json"),
      `${JSON.stringify(
        {
          name: "rootdir-smoke",
          private: true,
          version: "0.0.0",
          type: "module",
          scripts: { test: "jest" },
          devDependencies: {
            jest: "29.7.0",
            typescript: "6.0.3",
          },
          jest: { testEnvironment: "node" },
        },
        null,
        2,
      )}\n`,
    );
    await fs.writeFile(
      path.join(tempRoot, "tsconfig.json"),
      `${JSON.stringify(
        {
          compilerOptions: {
            rootDir: "src",
            strict: true,
            noEmit: true,
          },
        },
        null,
        2,
      )}\n`,
    );
    await fs.writeFile(path.join(tempRoot, "src", "example.test.ts"), "");
    const plan = await planMigration(tempRoot);
    await applyDeterministic(tempRoot, plan);
    if (
      !(await fs
        .stat(path.join(tempRoot, "vitest.config.mjs"))
        .catch(() => null))
    ) {
      throw new Error("rootDir smoke did not emit vitest.config.mjs");
    }
    if (
      await fs.stat(path.join(tempRoot, "vitest.config.ts")).catch(() => null)
    ) {
      throw new Error("rootDir smoke unexpectedly emitted vitest.config.ts");
    }
    const tscPath = path.join(
      fixturesRoot,
      "..",
      "..",
      "node_modules",
      "typescript",
      "bin",
      "tsc",
    );
    try {
      await execFileAsync(process.execPath, [
        tscPath,
        "--noEmit",
        "-p",
        tempRoot,
      ]);
    } catch (error) {
      const output = `${error.stdout ?? ""}${error.stderr ?? ""}`;
      throw new Error(`rootDir smoke tsc failed: ${output}`);
    }
    console.log("rootDir vitest.config.mjs smoke: PASS");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

async function verifyHelperWithoutJestGlobalsStaysOutOfScope() {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "parallel-blitz-helper-scope-"),
  );
  try {
    await fs.mkdir(path.join(tempRoot, "src", "util"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "package.json"),
      `${JSON.stringify(
        {
          name: "helper-scope",
          private: true,
          version: "0.0.0",
          type: "module",
          scripts: { test: "jest" },
          devDependencies: {
            "@types/jest": "29.5.14",
            jest: "29.7.0",
            "ts-jest": "29.1.2",
            typescript: "5.5.4",
          },
          jest: { testEnvironment: "node" },
        },
        null,
        2,
      )}\n`,
    );
    await fs.writeFile(
      path.join(tempRoot, "tsconfig.json"),
      `${JSON.stringify(
        { compilerOptions: { types: ["node", "jest"] } },
        null,
        2,
      )}\n`,
    );
    await fs.writeFile(
      path.join(tempRoot, "src", "util", "example.spec.ts"),
      `import { describe, expect, it } from "@jest/globals";
import { makeMock } from "./helper";

describe("helper scope", () => {
  it("uses the helper", () => {
    expect(makeMock()()).toBe("value");
  });
});
`,
    );
    await fs.writeFile(
      path.join(tempRoot, "src", "util", "helper.ts"),
      `export function makeMock() {
  return jest.fn(() => "value");
}
`,
    );
    const plan = await planMigration(tempRoot);
    if (plan.editable.setup.includes("src/util/helper.ts")) {
      throw new Error("helper.ts without @jest/globals entered plan setup");
    }
    console.log("helper without @jest/globals stays out of scope: PASS");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

async function verifyJestGlobalsReferenceKeepsDependency() {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "parallel-blitz-jest-globals-reference-"),
  );
  try {
    await fs.cp(
      path.join(fixturesRoot, "f80-jest-globals-dependency", "input"),
      tempRoot,
      { recursive: true },
    );
    await fs.mkdir(path.join(tempRoot, "src", "lib"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "lib", "uses-globals.ts"),
      `import { expect } from "@jest/globals";

export function check(value: boolean) {
  expect(value).toBe(true);
}
`,
    );
    const plan = await planMigration(tempRoot);
    if (
      plan.editable.tests.includes("src/lib/uses-globals.ts") ||
      plan.editable.setup.includes("src/lib/uses-globals.ts")
    ) {
      throw new Error(
        "uses-globals.ts unexpectedly entered the migration plan",
      );
    }
    await applyDeterministic(tempRoot, plan);
    const packageJson = JSON.parse(
      await fs.readFile(path.join(tempRoot, "package.json"), "utf8"),
    );
    if (packageJson.devDependencies?.["@jest/globals"] !== "^29.7.0") {
      throw new Error(
        "migrated package.json dropped @jest/globals while uses-globals.ts still references it",
      );
    }
    console.log("non-test @jest/globals reference keeps dependency: PASS");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

async function verifyReferencedJestTransformFileRefuses() {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "parallel-blitz-transform-reference-"),
  );
  try {
    await fs.cp(
      path.join(fixturesRoot, "f81-jest-transform-file", "input"),
      tempRoot,
      { recursive: true },
    );
    const unreferencedPlan = await planMigration(tempRoot);
    if (
      unreferencedPlan.jestTransformFiles?.length !== 1 ||
      unreferencedPlan.jestTransformFiles[0] !== "tests/custom_transformer.js"
    ) {
      throw new Error(
        "unreferenced custom_transformer.js missed jestTransformFiles",
      );
    }
    if (
      !unreferencedPlan.editable.config.includes("tests/custom_transformer.js")
    ) {
      throw new Error(
        "unreferenced custom_transformer.js missed editable.config",
      );
    }
    console.log("unreferenced Jest transform file enters plan: PASS");
    await fs.mkdir(path.join(tempRoot, "scripts"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "scripts", "build.js"),
      `require('../tests/custom_transformer');
`,
    );
    let detail = null;
    try {
      await planMigration(tempRoot);
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    const expected =
      "unsupported Jest config key: transform (only ts-jest, babel-jest, @swc/jest or a repo-local Jest-only transformer is supported)";
    if (detail !== expected) {
      throw new Error(
        `referenced custom_transformer.js expected refusal ${expected}, got ${detail ?? "no refusal"}`,
      );
    }
    console.log("referenced Jest transform file refuses transform key: PASS");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

async function verifySiblingCoverageExtraFlagsDoNotPlanCoverage() {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "parallel-blitz-sibling-coverage-"),
  );
  try {
    await fs.cp(
      path.join(fixturesRoot, "f82-sibling-coverage-script", "input"),
      tempRoot,
      { recursive: true },
    );
    const packagePath = path.join(tempRoot, "package.json");
    const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
    packageJson.scripts["test:coverage"] = "jest --coverage --ci";
    await fs.writeFile(
      packagePath,
      `${JSON.stringify(packageJson, null, 2)}\n`,
    );
    const plan = await planMigration(tempRoot);
    if ("ciCoverage" in plan.testCommand) {
      throw new Error(
        "jest --coverage --ci sibling unexpectedly planned ciCoverage",
      );
    }
    console.log(
      "sibling jest --coverage with extra flags does not plan coverage: PASS",
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

async function verifyDirnameConfigMatrix() {
  const fixtureInput = path.join(fixturesRoot, "f74-rootdir-dirname", "input");
  const cases = [
    {
      name: "rootDir path.join(__dirname, 'src') refusal",
      config: `module.exports = {
  testEnvironment: "node",
  rootDir: path.join(__dirname, 'src'),
};
`,
    },
    {
      name: "rootDir path.resolve(__dirname) refusal",
      config: `module.exports = {
  testEnvironment: "node",
  rootDir: path.resolve(__dirname),
};
`,
    },
    {
      name: "testMatch [__dirname + '/x'] refusal",
      config: `module.exports = {
  testEnvironment: "node",
  testMatch: [__dirname + '/x'],
};
`,
    },
  ];
  for (const testCase of cases) {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "parallel-blitz-dirname-matrix-"),
    );
    try {
      await fs.cp(fixtureInput, tempRoot, { recursive: true });
      await fs.writeFile(
        path.join(tempRoot, "jest.config.js"),
        testCase.config,
      );
      let detail = null;
      let computed = null;
      try {
        computed = (await planMigration(tempRoot)).computedJestConfig;
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
      }
      if (detail !== null || computed !== "jest.config.js") {
        throw new Error(
          `${testCase.name}: expected tentative computed-config plan, got ${detail ?? String(computed)}`,
        );
      }
      console.log(`${testCase.name}: PASS`);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }
}

async function verifyJestConfigFlagRefusals() {
  const rootFixtureInput = path.join(
    fixturesRoot,
    "f76-jest-config-flag-root",
    "input",
  );
  const subdirFixtureInput = path.join(
    fixturesRoot,
    "f77-jest-config-flag-subdir",
    "input",
  );
  const rewritePackage = async (tempRoot, edit) => {
    const packagePath = path.join(tempRoot, "package.json");
    const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
    edit(packageJson);
    await fs.writeFile(
      packagePath,
      `${JSON.stringify(packageJson, null, 2)}\n`,
    );
  };
  const cases = [
    {
      name: "jest --config ../x.json refusal",
      input: rootFixtureInput,
      expected: "unsupported test script piece: --config",
      edit: async (tempRoot) => {
        await rewritePackage(tempRoot, (packageJson) => {
          packageJson.scripts.test = "jest --config ../x.json";
        });
      },
    },
    {
      name: "jest duplicate --config refusal",
      input: rootFixtureInput,
      expected: "unsupported test script piece: --config",
      edit: async (tempRoot) => {
        await rewritePackage(tempRoot, (packageJson) => {
          packageJson.scripts.test = "jest --config a.json --config b.json";
        });
      },
    },
    {
      name: "subfolder config without rootDir refusal",
      input: subdirFixtureInput,
      expected:
        "Jest config tests/jest-test.json resolves rootDir to tests, not the repo root",
      edit: async (tempRoot) => {
        const configPath = path.join(tempRoot, "tests", "jest-test.json");
        const config = JSON.parse(await fs.readFile(configPath, "utf8"));
        delete config.rootDir;
        await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
      },
    },
    {
      name: "second Jest config script refusal",
      input: rootFixtureInput,
      expected: "package.json scripts run Jest with different --config files",
      edit: async (tempRoot) => {
        await rewritePackage(tempRoot, (packageJson) => {
          packageJson.scripts["test:e2e"] = "jest --config e2e.json";
        });
      },
    },
  ];
  for (const testCase of cases) {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "parallel-blitz-config-flag-matrix-"),
    );
    try {
      await fs.cp(testCase.input, tempRoot, { recursive: true });
      await testCase.edit(tempRoot);
      let detail = null;
      try {
        await planMigration(tempRoot);
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
      }
      if (detail !== testCase.expected) {
        throw new Error(
          `${testCase.name}: expected refusal ${testCase.expected}, got ${detail ?? "no refusal"}`,
        );
      }
      console.log(`${testCase.name}: PASS`);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }
}

async function verifyCoverageRootDirIgnoreLeftOut() {
  const fixtureInput = path.join(
    fixturesRoot,
    "f75-coverage-rootdir-ignore",
    "input",
  );
  const cases = ["<rootDir>/(dist|lib)/", "<rootDir>/../x/"];
  for (const pattern of cases) {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "parallel-blitz-coverage-rootdir-matrix-"),
    );
    try {
      await fs.cp(fixtureInput, tempRoot, { recursive: true });
      await fs.writeFile(
        path.join(tempRoot, "jest.config.js"),
        `module.exports = {
  testEnvironment: "node",
  collectCoverageFrom: ["src/**/*.ts", "app.ts"],
  coverageDirectory: "coverage",
  coveragePathIgnorePatterns: ["${pattern}"],
  transform: {
    "^.+\\.ts$": "ts-jest",
  },
};
`,
      );
      const plan = await planMigration(tempRoot, { ciCoverage: true });
      const gaps = (plan.configGaps ?? []).map((gap) => gap.setting);
      const expected = `coveragePathIgnorePatterns ${JSON.stringify(pattern)}`;
      if (gaps.length !== 1 || gaps[0] !== expected) {
        throw new Error(
          `coveragePathIgnorePatterns ${pattern}: expected it left out, got ${JSON.stringify(gaps)}`,
        );
      }
      console.log(`coveragePathIgnorePatterns ${pattern} left out: PASS`);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }
}

async function verifyRootOnlyPnpmWorkspaceStaysSinglePackage() {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "parallel-blitz-root-only-pnpm-workspace-"),
  );
  try {
    await fs.cp(
      path.join(fixturesRoot, "f143-settings-only-pnpm-workspace", "input"),
      tempRoot,
      { recursive: true },
    );
    await fs.writeFile(
      path.join(tempRoot, "pnpm-workspace.yaml"),
      'packages: ["."]\nonlyBuiltDependencies:\n  - esbuild\n',
    );
    await planMigration(tempRoot);
    console.log("root-only pnpm-workspace.yaml stays single-package: PASS");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

async function verifyInlineGlobalSetupPlanIncludesSource() {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "parallel-blitz-inline-global-setup-plan-"),
  );
  try {
    await fs.cp(
      path.join(fixturesRoot, "f135-inline-global-setup", "input"),
      tempRoot,
      { recursive: true },
    );
    const plan = await planMigration(tempRoot);
    if (!plan.editable.config.includes("jest.globalSetup.js")) {
      throw new Error(
        `jest.globalSetup.js missing from editable.config: ${JSON.stringify(plan.editable.config)}`,
      );
    }
    console.log("inlined Jest global setup enters plan: PASS");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

async function verifyScriptRunFlags() {
  const fixtureInput = path.join(
    fixturesRoot,
    "f01-globals-and-jest-fn",
    "input",
  );
  const cases = [
    ["jest --watchAll", "vitest --watch", { watch: true }],
    ["jest --watch=false", "vitest run", {}],
    ["jest --watchAll=false", "vitest run", {}],
    ["jest -b", "vitest run --bail=1", { args: ["--bail=1"] }],
    ["jest --bail=3", "vitest run --bail=3", { args: ["--bail=3"] }],
    [
      "jest --maxWorkers 50%",
      "vitest run --maxWorkers=50%",
      { args: ["--maxWorkers=50%"] },
    ],
    [
      "npm run build:chrome && npx jest",
      "npm run build:chrome && vitest run",
      {
        scriptHead: "npm run build:chrome",
        args: [],
        sibling: ["test-without-building", "npx jest", "vitest run"],
      },
    ],
    [
      "pnpm run grammar && jest --coverage",
      "pnpm run grammar && vitest run --coverage",
      { scriptHead: "pnpm run grammar" },
    ],
  ];
  for (const [script, expected, shape] of cases) {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "parallel-blitz-run-flags-"),
    );
    try {
      await fs.cp(fixtureInput, tempRoot, { recursive: true });
      const packagePath = path.join(tempRoot, "package.json");
      const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
      packageJson.scripts.test = script;
      if (shape.sibling !== undefined) {
        packageJson.scripts[shape.sibling[0]] = shape.sibling[1];
      }
      await fs.writeFile(
        packagePath,
        `${JSON.stringify(packageJson, null, 2)}\n`,
      );
      const plan = await planMigration(tempRoot);
      const result = await applyDeterministic(tempRoot, plan);
      const migrated = JSON.parse(await fs.readFile(packagePath, "utf8"));
      if (migrated.scripts.test !== expected) {
        throw new Error(
          `${script}: expected ${expected}, got ${migrated.scripts.test}`,
        );
      }
      if (shape.watch !== undefined && plan.testCommand.watch !== true) {
        throw new Error(`${script}: watch was not recorded`);
      }
      if (
        shape.scriptHead !== undefined &&
        plan.testCommand.scriptHead !== shape.scriptHead
      ) {
        throw new Error(
          `${script}: scriptHead ${JSON.stringify(plan.testCommand.scriptHead)}`,
        );
      }
      if (
        shape.sibling !== undefined &&
        migrated.scripts[shape.sibling[0]] !== shape.sibling[2]
      ) {
        throw new Error(
          `${script}: sibling expected ${shape.sibling[2]}, got ${migrated.scripts[shape.sibling[0]]}`,
        );
      }
      if (
        shape.args !== undefined &&
        JSON.stringify(plan.testCommand.jestArgs) !== JSON.stringify(shape.args)
      ) {
        throw new Error(
          `${script}: jestArgs ${JSON.stringify(plan.testCommand.jestArgs)}`,
        );
      }
      if (result.notices.length !== 0) {
        throw new Error(
          `${script}: unexpected notices ${JSON.stringify(result.notices)}`,
        );
      }
      console.log(`${script} mapping: PASS`);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }
  const forceRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "parallel-blitz-force-exit-"),
  );
  try {
    await fs.cp(fixtureInput, forceRoot, { recursive: true });
    const packagePath = path.join(forceRoot, "package.json");
    const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
    packageJson.scripts.test = "jest --forceExit";
    await fs.writeFile(
      packagePath,
      `${JSON.stringify(packageJson, null, 2)}\n`,
    );
    const plan = await planMigration(forceRoot);
    const result = await applyDeterministic(forceRoot, plan);
    const expectedNotice =
      "Dropped Jest --forceExit; Vitest run mode exits by itself after teardownTimeout.";
    if (
      !plan.testCommand.forceExit ||
      !result.notices.includes(expectedNotice)
    ) {
      throw new Error(
        `forceExit notice missing: ${JSON.stringify(result.notices)}`,
      );
    }
    console.log("jest --forceExit notice: PASS");
  } finally {
    await fs.rm(forceRoot, { recursive: true, force: true });
  }
  for (const script of [
    "tsc && jest",
    "npm run a && npm run b && jest",
    "npm run build && jest && npm run lint",
    "jest && jest",
  ]) {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "parallel-blitz-script-head-refusal-"),
    );
    try {
      await fs.cp(fixtureInput, tempRoot, { recursive: true });
      const packagePath = path.join(tempRoot, "package.json");
      const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
      packageJson.scripts.test = script;
      await fs.writeFile(
        packagePath,
        `${JSON.stringify(packageJson, null, 2)}\n`,
      );
      let detail = null;
      try {
        await planMigration(tempRoot);
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
      }
      if (!detail?.startsWith("unsupported test script piece:")) {
        throw new Error(
          `${script}: expected script-head refusal, got ${detail ?? "no refusal"}`,
        );
      }
      console.log(`${script} script-head refusal: PASS`);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }
  for (const script of [
    "jest --watch --watchAll",
    "jest --bail --bail=2",
    "jest --maxWorkers=2 --maxWorkers=50%",
  ]) {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "parallel-blitz-run-flag-duplicate-"),
    );
    try {
      await fs.cp(fixtureInput, tempRoot, { recursive: true });
      const packagePath = path.join(tempRoot, "package.json");
      const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
      packageJson.scripts.test = script;
      await fs.writeFile(
        packagePath,
        `${JSON.stringify(packageJson, null, 2)}\n`,
      );
      let detail = null;
      try {
        await planMigration(tempRoot);
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
      }
      if (!detail?.startsWith("unsupported test script piece:")) {
        throw new Error(
          `${script}: expected duplicate refusal, got ${detail ?? "no refusal"}`,
        );
      }
      console.log(`${script} duplicate refusal: PASS`);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }
}

await verifyRootDirConfigSmoke();
await verifyHelperWithoutJestGlobalsStaysOutOfScope();
await verifyJestGlobalsReferenceKeepsDependency();
await verifyReferencedJestTransformFileRefuses();
await verifyInlineGlobalSetupPlanIncludesSource();
await verifyRootOnlyPnpmWorkspaceStaysSinglePackage();
await verifySiblingCoverageExtraFlagsDoNotPlanCoverage();
await verifyDirnameConfigMatrix();
await verifyCoverageRootDirIgnoreLeftOut();
await verifyJestConfigFlagRefusals();
await verifyScriptRunFlags();

if (failures > 0) {
  console.error(`${failures} fixture(s) failed`);
  process.exit(1);
}
console.log(
  `${fixtureNames.length}/${fixtureNames.length} fixtures passed byte comparison and idempotence`,
);
