import path from "node:path";

import { Refusal } from "../../contracts/index.js";
import { normalizeRelativePath } from "./fs-utils.js";

export type JestConfigKeyCategory =
  "translated" | "conditional" | "ignored" | "refused";

export interface JestConfigKeyRegistryEntry {
  readonly category: JestConfigKeyCategory;
  readonly reason: string;
}

export interface JestConfigKeyValidationContext {
  readonly rootDir: string;
  readonly jestTransformFiles?: readonly string[];
}

export const JEST_CONFIG_KEY_REGISTRY: Readonly<
  Record<string, JestConfigKeyRegistryEntry>
> = {
  rootDir: { category: "translated", reason: "test file and setup resolution" },
  roots: { category: "translated", reason: "test discovery roots" },
  testMatch: { category: "translated", reason: "test file selection" },
  testRegex: { category: "translated", reason: "test file selection" },
  testPathIgnorePatterns: {
    category: "translated",
    reason: "test file selection",
  },
  modulePathIgnorePatterns: {
    category: "translated",
    reason: "test file selection",
  },
  moduleFileExtensions: {
    category: "translated",
    reason: "module resolution",
  },
  moduleNameMapper: { category: "translated", reason: "Vitest aliases" },
  moduleDirectories: { category: "translated", reason: "Vitest aliases" },
  modulePaths: { category: "translated", reason: "Vitest aliases" },
  setupFiles: { category: "translated", reason: "Vitest setup files" },
  setupFilesAfterEnv: {
    category: "translated",
    reason: "Vitest setup files",
  },
  testTimeout: { category: "translated", reason: "Vitest test timeout" },
  clearMocks: { category: "translated", reason: "Vitest mock clearing" },
  resetMocks: { category: "translated", reason: "Vitest mock resets" },
  restoreMocks: { category: "translated", reason: "Vitest mock restoration" },
  maxWorkers: { category: "translated", reason: "test worker parallelism" },
  collectCoverage: { category: "translated", reason: "coverage collection" },
  collectCoverageFrom: { category: "translated", reason: "coverage inputs" },
  coverageDirectory: { category: "translated", reason: "coverage output" },
  coveragePathIgnorePatterns: {
    category: "translated",
    reason: "coverage exclusions",
  },
  coverageProvider: { category: "translated", reason: "coverage provider" },
  coverageReporters: { category: "translated", reason: "coverage reporters" },
  coverageThreshold: { category: "translated", reason: "coverage thresholds" },
  testEnvironment: {
    category: "conditional",
    reason: "only node and jsdom environments are supported",
  },
  testEnvironmentOptions: {
    category: "conditional",
    reason: "only the url option is supported",
  },
  automock: { category: "conditional", reason: "only false is supported" },
  timers: { category: "conditional", reason: "only real timers are supported" },
  fakeTimers: {
    category: "conditional",
    reason: "only enableGlobally false is supported",
  },
  reporters: { category: "translated", reason: "Vitest reporters" },
  preset: {
    category: "conditional",
    reason: "Vitest transpiles TypeScript natively",
  },
  transform: {
    category: "conditional",
    reason: "Vitest transforms TS/JS itself",
  },
  testRunner: {
    category: "conditional",
    reason: "only the default jest-circus runner is ignored",
  },
  globals: {
    category: "translated",
    reason: "primitive values are injected before setup files",
  },
  globalSetup: {
    category: "translated",
    reason: "zero-parameter hooks run through Vitest globalSetup",
  },
  globalTeardown: {
    category: "translated",
    reason: "zero-parameter hooks run through Vitest globalSetup teardown",
  },
  verbose: { category: "ignored", reason: "reporter verbosity only" },
  bail: {
    category: "ignored",
    reason:
      "only changes behaviour after a failure; the migration requires a green baseline",
  },
  cacheDirectory: { category: "ignored", reason: "Jest's own cache" },
  watchPlugins: { category: "ignored", reason: "watch mode only" },
  watchPathIgnorePatterns: { category: "ignored", reason: "watch mode only" },
  watchman: { category: "ignored", reason: "watch mode only" },
  notify: { category: "ignored", reason: "desktop notifications" },
  notifyMode: { category: "ignored", reason: "desktop notifications" },
  errorOnDeprecated: {
    category: "ignored",
    reason: "Jest API deprecation warnings",
  },
  displayName: { category: "ignored", reason: "a label for a single project" },
  slowTestThreshold: {
    category: "ignored",
    reason: "reporting and diagnostics only",
  },
  openHandlesTimeout: {
    category: "ignored",
    reason: "reporting and diagnostics only",
  },
  testLocationInResults: {
    category: "ignored",
    reason: "reporting and diagnostics only",
  },
  detectOpenHandles: {
    category: "ignored",
    reason: "reporting and diagnostics only",
  },
  workerIdleMemoryLimit: { category: "ignored", reason: "worker recycling" },
  forceExit: {
    category: "ignored",
    reason: "Vitest run mode exits by itself after teardownTimeout",
  },
  workerThreads: {
    category: "ignored",
    reason: "Jest worker implementation; Vitest picks its own pool",
  },
  ci: {
    category: "ignored",
    reason:
      "snapshot write policy; the migration runs with snapshot updates disabled",
  },
  transformIgnorePatterns: {
    category: "ignored",
    reason:
      "Vitest does not transform dependencies; ESM in node_modules loads natively",
  },
  extensionsToTreatAsEsm: {
    category: "ignored",
    reason: "Vitest runs tests as native ESM",
  },
  $schema: { category: "ignored", reason: "editor metadata" },
  projects: {
    category: "conditional",
    reason: "only root-owned workspace projects are supported",
  },
  runner: { category: "refused", reason: "custom test runner" },
  testSequencer: { category: "refused", reason: "custom test ordering" },
  resolver: { category: "refused", reason: "custom module resolution" },
  haste: { category: "refused", reason: "custom Haste configuration" },
  dependencyExtractor: {
    category: "refused",
    reason: "custom dependency extraction",
  },
  snapshotResolver: {
    category: "refused",
    reason: "custom snapshot resolution",
  },
  snapshotSerializers: {
    category: "refused",
    reason: "custom snapshot serialisation",
  },
  snapshotFormat: { category: "refused", reason: "custom snapshot formatting" },
  sandboxInjectedGlobals: {
    category: "refused",
    reason: "custom sandbox globals",
  },
  unmockedModulePathPatterns: {
    category: "refused",
    reason: "automocking control",
  },
  prettierPath: { category: "refused", reason: "snapshot formatting" },
  testResultsProcessor: {
    category: "refused",
    reason: "custom result processing",
  },
  testURL: { category: "refused", reason: "legacy jsdom URL setting" },
  randomize: { category: "refused", reason: "random test ordering" },
  showSeed: { category: "refused", reason: "random test ordering" },
  injectGlobals: {
    category: "refused",
    reason: "test global injection control",
  },
  forceCoverageMatch: {
    category: "refused",
    reason: "coverage matching control",
  },
  collectCoverageOnlyFrom: {
    category: "refused",
    reason: "coverage matching control",
  },
  testFailureExitCode: { category: "refused", reason: "exit status control" },
  waitForUnhandledRejections: {
    category: "refused",
    reason: "unhandled rejection control",
  },
  id: { category: "refused", reason: "project identity" },
  silent: { category: "refused", reason: "test output control" },
  maxConcurrency: { category: "refused", reason: "test concurrency control" },
};

const TEST_ENVIRONMENTS = new Set([
  "node",
  "jsdom",
  "jest-environment-node",
  "jest-environment-jsdom",
]);

const TS_JEST_PRESETS = new Set([
  "ts-jest",
  "ts-jest/presets/default",
  "ts-jest/presets/default-esm",
  "ts-jest/presets/js-with-ts",
  "ts-jest/presets/js-with-ts-esm",
  "ts-jest/presets/js-with-babel",
  "ts-jest/presets/js-with-babel-esm",
]);

const TEST_RUNNERS = new Set(["jest-circus", "jest-circus/runner"]);

// Transformers that only transpile TS/JS; Vitest does that itself, and the
// gates verify that behaviour matches.
const TRANSPILE_ONLY_TRANSFORMERS = ["ts-jest", "babel-jest", "@swc/jest"];

const PRESET_REFUSAL = "only ts-jest presets are supported";
const TRANSFORM_REFUSAL =
  "only ts-jest, babel-jest, @swc/jest or a repo-local Jest-only transformer is supported";
const TEST_RUNNER_REFUSAL = "only the default jest-circus runner is supported";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function registryReason(key: string): string {
  return JEST_CONFIG_KEY_REGISTRY[key]?.reason ?? "unsupported value";
}

function transformerWithOptions(value: unknown, transformer: string): boolean {
  return (
    isArray(value) &&
    value.length === 2 &&
    value[0] === transformer &&
    isRecord(value[1])
  );
}

function resolveRepoLocalTransformer(
  configured: string,
  rootDir: string,
): string | null {
  let value = configured;
  if (value.startsWith("<rootDir>")) {
    value = value.slice("<rootDir>".length);
  }
  if (value.startsWith("./")) {
    value = value.slice(2);
  }
  if (value.startsWith("/")) {
    value = value.slice(1);
  }
  const base =
    rootDir === "."
      ? ""
      : normalizeRelativePath(rootDir.replace(/^<rootDir>\/?/, ""));
  const relative = normalizeRelativePath(path.posix.join(base, value));
  return relative.includes("..") ? null : relative;
}

function repoLocalTransformerIsSupported(
  configured: string,
  context: JestConfigKeyValidationContext,
): boolean {
  if (
    !["<rootDir>/", "./", "../"].some((prefix) => configured.startsWith(prefix))
  ) {
    return false;
  }
  if (context.jestTransformFiles === undefined) {
    return true;
  }
  const resolved = resolveRepoLocalTransformer(configured, context.rootDir);
  return resolved !== null && context.jestTransformFiles.includes(resolved);
}

function transformValueIsSupported(
  value: unknown,
  context: JestConfigKeyValidationContext,
): boolean {
  if (
    TRANSPILE_ONLY_TRANSFORMERS.some(
      (transformer) =>
        value === transformer || transformerWithOptions(value, transformer),
    )
  ) {
    return true;
  }
  return (
    typeof value === "string" && repoLocalTransformerIsSupported(value, context)
  );
}

export function conditionalRejection(
  key: string,
  value: unknown,
  context: JestConfigKeyValidationContext,
): string | null {
  const reason = registryReason(key);
  switch (key) {
    case "testEnvironment":
      return typeof value === "string" && TEST_ENVIRONMENTS.has(value)
        ? null
        : reason;
    case "testEnvironmentOptions":
      return isRecord(value) &&
        Object.entries(value).every(
          ([name, entry]) => name === "url" && typeof entry === "string",
        )
        ? null
        : reason;
    case "automock":
      return value === false ? null : reason;
    case "timers":
      return value === "real" ? null : reason;
    case "fakeTimers":
      return isRecord(value) &&
        (Object.keys(value).length === 0 ||
          (Object.keys(value).length === 1 &&
            Object.prototype.hasOwnProperty.call(value, "enableGlobally") &&
            value.enableGlobally === false))
        ? null
        : reason;
    case "preset":
      return typeof value === "string" && TS_JEST_PRESETS.has(value)
        ? null
        : PRESET_REFUSAL;
    case "transform":
      return isRecord(value) &&
        Object.values(value).every((entry) =>
          transformValueIsSupported(entry, context),
        )
        ? null
        : TRANSFORM_REFUSAL;
    case "testRunner":
      return typeof value === "string" && TEST_RUNNERS.has(value)
        ? null
        : TEST_RUNNER_REFUSAL;
    case "projects":
      return isArray(value) && value.length > 0 ? null : reason;
    default:
      return reason;
  }
}

function unsupportedJestConfigKey(key: string, why?: string): never {
  throw new Refusal(
    "unsupported-config",
    `unsupported Jest config key: ${key}${why === undefined ? "" : ` (${why})`}`,
  );
}

export function assertJestConfigKeysSupported(
  raw: Readonly<Record<string, unknown>>,
  context: JestConfigKeyValidationContext,
): void {
  for (const key of Object.keys(raw)) {
    const entry = JEST_CONFIG_KEY_REGISTRY[key];
    if (entry === undefined || entry.category === "refused") {
      unsupportedJestConfigKey(key);
    }
    if (entry.category !== "conditional") continue;
    const rejection = conditionalRejection(key, raw[key], context);
    if (rejection !== null) unsupportedJestConfigKey(key, rejection);
  }
}
