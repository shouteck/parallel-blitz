import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";
import { coverageThresholds } from "../../../dist/engine/internal/coverage-settings.js";

let base;
let repoIndex = 0;

function writeRepo(label, jestConfig, options = {}) {
  repoIndex += 1;
  const work = path.join(base, `case-${String(repoIndex)}`);
  fs.mkdirSync(path.join(work, "src", "__tests__"), { recursive: true });
  fs.mkdirSync(path.join(work, "tests"), { recursive: true });
  fs.writeFileSync(path.join(work, "src", "__tests__", "example.test.ts"), "");
  fs.writeFileSync(
    path.join(work, "setup.js"),
    options.setupSource ?? "module.exports = () => {};\n",
  );
  fs.writeFileSync(path.join(work, "tests", "custom_transformer.js"), "");
  fs.writeFileSync(
    path.join(work, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          types: ["jest"],
          noEmit: true,
        },
      },
      null,
      2,
    )}\n`,
  );
  const packageJson = {
    name: `config-keys-${String(repoIndex)}`,
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: {
      test: "jest",
    },
    devDependencies: {
      "@types/jest": "29.5.14",
      jest: "29.7.0",
      "ts-jest": "29.1.2",
      typescript: "5.5.4",
    },
  };
  if (options.fileConfig === true) {
    fs.writeFileSync(
      path.join(work, "jest.config.js"),
      `module.exports = ${JSON.stringify(jestConfig, null, 2)};\n`,
    );
  } else {
    packageJson.jest = {
      testEnvironment: "node",
      testMatch: ["**/__tests__/**/*.test.ts"],
      ...jestConfig,
    };
  }
  fs.writeFileSync(
    path.join(work, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
  );
  return work;
}

async function planDetail(label, jestConfig, options = {}) {
  return (await planOutcome(label, jestConfig, options)).detail;
}

// A planned run's config gaps as "setting: reason" rows, or the refusal.
async function planOutcome(label, jestConfig, options = {}) {
  const repo = writeRepo(label, jestConfig, options);
  try {
    const plan = await planMigration(repo);
    return {
      detail: null,
      gaps: (plan.configGaps ?? []).map(
        (gap) => `${gap.setting}: ${gap.reason}`,
      ),
    };
  } catch (error) {
    return {
      detail: error instanceof Error ? error.message : String(error),
      gaps: [],
    };
  }
}

function assertPlanned(label, detail) {
  assert.equal(detail, null, `${label}: expected planning, got ${detail}`);
}

function assertRefusal(label, detail, expected) {
  assert.equal(
    detail,
    expected,
    `${label}: expected refusal ${JSON.stringify(expected)}, got ${JSON.stringify(detail)}`,
  );
}

const translatedCases = [
  ["rootDir", "."],
  ["roots", ["<rootDir>/src"]],
  ["testMatch", ["**/__tests__/**/*.test.ts"]],
  ["testRegex", "(/__tests__/.*|(\\.|/)(test|spec))\\.(jsx?|tsx?)$"],
  ["testPathIgnorePatterns", ["/node_modules/"]],
  ["modulePathIgnorePatterns", ["<rootDir>/dist/"]],
  ["moduleFileExtensions", ["js", "ts"]],
  ["moduleNameMapper", { "^@/sub/mod$": "<rootDir>/src/sub/mod" }],
  ["moduleDirectories", ["node_modules", "src"]],
  ["modulePaths", ["<rootDir>/src"]],
  ["setupFiles", ["./setup.js"]],
  ["setupFilesAfterEnv", ["./setup.js"]],
  ["testTimeout", 15000],
  ["clearMocks", true],
  ["resetMocks", true],
  ["restoreMocks", true],
  ["maxWorkers", 1],
  ["collectCoverage", true],
  ["collectCoverageFrom", ["src/**/*.ts"]],
  ["coverageDirectory", "coverage"],
  ["coveragePathIgnorePatterns", ["<rootDir>/dist/"]],
  ["coverageProvider", "v8"],
  ["coverageReporters", ["clover", "json"]],
  ["coverageThreshold", { global: { lines: 80 } }],
];

const ignoredCases = [
  ["verbose", true],
  ["bail", true],
  ["cacheDirectory", "<rootDir>/.jest-cache"],
  ["watchPlugins", []],
  ["watchPathIgnorePatterns", []],
  ["watchman", true],
  ["notify", false],
  ["notifyMode", "failure"],
  ["errorOnDeprecated", false],
  ["displayName", "api"],
  ["slowTestThreshold", 5],
  ["openHandlesTimeout", 1000],
  ["testLocationInResults", false],
  ["detectOpenHandles", false],
  ["workerIdleMemoryLimit", 0.5],
  ["workerThreads", true],
  ["ci", true],
  ["transformIgnorePatterns", ["/node_modules/"]],
  ["extensionsToTreatAsEsm", [".ts"]],
  ["$schema", "https://json.schemastore.org/jestrc"],
];

const acceptedTransform = {
  "^.+\\.ts$": "ts-jest",
  "^.+\\.tsx$": ["ts-jest", { isolatedModules: true }],
  "^.+\\.js$": "babel-jest",
  "^.+\\.jsx$": ["babel-jest", {}],
  "^.+\\.cts$": "@swc/jest",
  "^.+\\.cjs$": ["@swc/jest", { jsc: { parser: { syntax: "typescript" } } }],
  "^.+\\.mts$": "<rootDir>/tests/custom_transformer.js",
};

const conditionalAcceptedCases = [
  ...["node", "jsdom", "jest-environment-node", "jest-environment-jsdom"].map(
    (value) => [`testEnvironment ${value}`, { testEnvironment: value }],
  ),
  ["testEnvironmentOptions empty", { testEnvironmentOptions: {} }],
  [
    "testEnvironmentOptions url",
    { testEnvironmentOptions: { url: "https://example.com/" } },
  ],
  ["automock false", { automock: false }],
  ["timers real", { timers: "real" }],
  ["fakeTimers empty", { fakeTimers: {} }],
  ["fakeTimers disabled", { fakeTimers: { enableGlobally: false } }],
  ["reporters string", { reporters: "default" }],
  ["reporters array", { reporters: ["default"] }],
  ["reporters jest-junit", { reporters: ["default", "jest-junit"] }],
  ["reporters github-actions", { reporters: ["github-actions"] }],
  ["reporters dropped", { reporters: ["jest-silent-reporter"] }],
  ...[
    "ts-jest",
    "ts-jest/presets/default",
    "ts-jest/presets/default-esm",
    "ts-jest/presets/js-with-ts",
    "ts-jest/presets/js-with-ts-esm",
    "ts-jest/presets/js-with-babel",
    "ts-jest/presets/js-with-babel-esm",
  ].map((value) => [`preset ${value}`, { preset: value }]),
  ["transform supported values", { transform: acceptedTransform }],
  ["testRunner jest-circus", { testRunner: "jest-circus" }],
  ["testRunner path", { testRunner: "jest-circus/runner" }],
  ["globals empty", { globals: {} }],
  ["globals ts-jest", { globals: { "ts-jest": { isolatedModules: true } } }],
];

// Conditionally supported keys with an unsupported value are left out.
const conditionalRejectedCases = [
  [
    "testEnvironment custom",
    { testEnvironment: "jest-environment-jsdom-global" },
    "testEnvironment: only node and jsdom environments are supported",
  ],
  [
    "testEnvironmentOptions html",
    { testEnvironmentOptions: { html: "<p/>" } },
    "testEnvironmentOptions: only the url option is supported",
  ],
  ["automock true", { automock: true }, "automock: only false is supported"],
  ["timers fake", { timers: "fake" }, "timers: only real timers are supported"],
  [
    "fakeTimers enabled",
    { fakeTimers: { enableGlobally: true } },
    "fakeTimers: only enableGlobally false is supported",
  ],
  [
    "preset jest-expo",
    { preset: "jest-expo" },
    "preset: only ts-jest presets are supported",
  ],
  [
    "transform vue",
    { transform: { "^.+\\.vue$": "@vue/vue3-jest" } },
    "transform: only ts-jest, babel-jest, @swc/jest or a repo-local Jest-only transformer is supported",
  ],
  [
    "testRunner jasmine",
    { testRunner: "jest-jasmine2" },
    "testRunner: only the default jest-circus runner is supported",
  ],
  [
    "globals non-primitive value",
    { globals: { cfg: { a: 1 } } },
    'globals "cfg": not a primitive value',
  ],
];

// globalSetup files that cannot be read still refuse the run.
const globalSetupRefusalCases = [
  [
    "globalSetup with parameters",
    { globalSetup: "./setup.js" },
    "unsupported Jest config key: globalSetup (exported function must not use parameters)",
    { setupSource: "module.exports = (globalConfig) => {};\n" },
  ],
  [
    "globalSetup missing file",
    { globalSetup: "./missing-global-setup.js" },
    "unsupported Jest config key: globalSetup (file not found: missing-global-setup.js)",
  ],
  [
    "globalSetup bad export",
    { globalSetup: "./setup.js" },
    "unsupported Jest config key: globalSetup (exported function must be module.exports or a default export)",
    { setupSource: "module.exports = {};\n" },
  ],
];

// Keys with no Vitest translation, and unknown keys, are left out.
const refusedCases = [
  [
    "snapshotSerializers",
    { snapshotSerializers: ["serializer"] },
    "snapshotSerializers: custom snapshot serialisation has no exact Vitest equivalent",
  ],
  [
    "projects",
    { projects: [] },
    "projects: only root-owned workspace projects are supported",
  ],
  [
    "unknown testMatchh",
    { testMatchh: ["**/*.test.ts"] },
    "testMatchh: not a Jest option Parallel Blitz can translate",
  ],
];

let translated;
let ignored;
let conditionalAccepted;
let conditionalRejected;
let globalSetupRefused;
let refused;
let fileThresholds;
let dotThreshold;
let thresholdRefusals;
let fileConfigUnknownDetail;
let fileConfigSupportedDetail;
let forceExitNotices;
let forceExitFalseNotices;

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-config-keys-")),
  );
  translated = [];
  for (const [key, value] of translatedCases) {
    translated.push([
      `translated ${key}`,
      await planDetail(`translated ${key}`, { [key]: value }),
    ]);
  }
  ignored = [];
  for (const [key, value] of ignoredCases) {
    ignored.push([
      `ignored ${key}`,
      await planDetail(`ignored ${key}`, { [key]: value }),
    ]);
  }
  conditionalAccepted = [];
  for (const [label, config, options] of conditionalAcceptedCases) {
    conditionalAccepted.push([
      `conditional ${label}`,
      await planDetail(`conditional ${label}`, config, options),
    ]);
  }
  conditionalRejected = [];
  for (const [label, config, expected] of conditionalRejectedCases) {
    conditionalRejected.push([
      label,
      await planOutcome(label, config),
      expected,
    ]);
  }
  globalSetupRefused = [];
  for (const [label, config, expected, options] of globalSetupRefusalCases) {
    globalSetupRefused.push([
      label,
      await planDetail(label, config, options),
      expected,
    ]);
  }
  refused = [];
  for (const [label, config, expected] of refusedCases) {
    refused.push([label, await planOutcome(label, config), expected]);
  }

  const coverageRepo = writeRepo("file coverage thresholds", {});
  fs.mkdirSync(path.join(coverageRepo, "worker"), { recursive: true });
  fs.writeFileSync(path.join(coverageRepo, "worker/index.js"), "");
  fs.writeFileSync(path.join(coverageRepo, "src/main.ts"), "");
  fileThresholds = coverageThresholds(
    {
      "worker/index.js": {
        statements: 95,
        branches: 90,
        functions: 95,
        lines: 95,
      },
      "src/main.ts": { statements: 85, branches: 78, functions: 88, lines: 85 },
    },
    coverageRepo,
  );
  dotThreshold = coverageThresholds(
    { "./src/main.ts": { statements: 85 } },
    coverageRepo,
  );
  thresholdRefusals = [];
  for (const [label, value] of [
    ["glob", { "src/*.ts": { lines: 80 } }],
    ["directory", { src: { lines: 80 } }],
    ["missing", { "src/missing.ts": { lines: 80 } }],
    [
      "file plus global",
      { "src/main.ts": { lines: 80 }, global: { lines: 80 } },
    ],
  ]) {
    let refusedValue = false;
    try {
      coverageThresholds(value, coverageRepo);
    } catch {
      refusedValue = true;
    }
    thresholdRefusals.push([label, refusedValue]);
  }
  fileConfigUnknownDetail = await planOutcome(
    "file config unknown key",
    { testMatchh: ["**/*.test.ts"] },
    { fileConfig: true },
  );
  fileConfigSupportedDetail = await planDetail(
    "file config supported keys",
    {
      testEnvironment: "node",
      testMatch: ["**/__tests__/**/*.test.ts"],
      verbose: true,
    },
    { fileConfig: true },
  );

  const forceExitRepo = writeRepo("forceExit true", { forceExit: true });
  const forceExitResult = await applyDeterministic(
    forceExitRepo,
    await planMigration(forceExitRepo),
  );
  forceExitNotices = forceExitResult.notices.filter((notice) =>
    notice.startsWith("Dropped Jest --forceExit"),
  );
  const forceExitFalseRepo = writeRepo("forceExit false", {
    forceExit: false,
  });
  const forceExitFalseResult = await applyDeterministic(
    forceExitFalseRepo,
    await planMigration(forceExitFalseRepo),
  );
  forceExitFalseNotices = forceExitFalseResult.notices.filter((notice) =>
    notice.startsWith("Dropped Jest --forceExit"),
  );
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("config-keys: translated keys are accepted", () => {
  for (const [label, detail] of translated) assertPlanned(label, detail);
});
test("config-keys: ignored keys are accepted", () => {
  for (const [label, detail] of ignored) assertPlanned(label, detail);
});
test("config-keys: conditionally supported keys are accepted", () => {
  for (const [label, detail] of conditionalAccepted)
    assertPlanned(label, detail);
});
function assertLeftOut(label, outcome, expected) {
  assert.deepEqual(
    outcome,
    { detail: null, gaps: [expected] },
    `${label}: expected the run to plan with ${JSON.stringify(expected)} left out`,
  );
}

test("config-keys: conditionally unsupported keys are left out with their reasons", () => {
  for (const [label, outcome, expected] of conditionalRejected)
    assertLeftOut(label, outcome, expected);
});
test("config-keys: unreadable globalSetup files refuse with their reasons", () => {
  for (const [label, detail, expected] of globalSetupRefused)
    assertRefusal(label, detail, expected);
});
test("config-keys: unsupported keys are left out with their reasons", () => {
  for (const [label, outcome, expected] of refused)
    assertLeftOut(label, outcome, expected);
});
test("config-keys: file coverage thresholds translate by repository-relative path", () => {
  assert.ok(
    fileThresholds?.files["worker/index.js"]?.branches === 90 &&
      fileThresholds.files["src/main.ts"]?.functions === 88,
    `file coverage thresholds did not translate: ${JSON.stringify(fileThresholds)}`,
  );
});
test("config-keys: dot-slash file coverage thresholds translate", () => {
  assert.equal(
    dotThreshold?.files["src/main.ts"]?.statements,
    85,
    "./ file coverage threshold did not translate",
  );
});
test("config-keys: unsupported coverage threshold shapes refuse", () => {
  for (const [label, refusedValue] of thresholdRefusals) {
    assert.ok(refusedValue, `coverageThreshold ${label} did not refuse`);
  }
});
test("config-keys: a file config unknown key is left out", () => {
  assertLeftOut(
    "file config unknown key",
    fileConfigUnknownDetail,
    "testMatchh: not a Jest option Parallel Blitz can translate",
  );
});
test("config-keys: a file config with supported keys is accepted", () => {
  assertPlanned("file config supported keys", fileConfigSupportedDetail);
});

test("config-keys: forceExit true produces exactly one drop notice", () => {
  assert.deepEqual(forceExitNotices, [
    "Dropped Jest --forceExit; Vitest run mode exits by itself after teardownTimeout.",
  ]);
});
test("config-keys: forceExit false produces no drop notice", () => {
  assert.deepEqual(forceExitFalseNotices, []);
});
