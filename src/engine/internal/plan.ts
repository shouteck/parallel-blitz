import path from "node:path";
import type { Plan } from "../../contracts/index.js";
import { Refusal } from "../../contracts/index.js";
import { listFilesRecursive, readTextIfExists } from "./fs-utils.js";
import { readJestConfig, type JestConfigInfo } from "./jest-config.js";
import { assertJestConfigKeysSupported } from "./jest-config-keys.js";
import { JEST_GLOBALS_FILE, primitiveJestGlobals } from "./jest-globals.js";
import {
  JEST_FN_GLOBAL_FILE,
  setupPackageJestFnStatus,
} from "./jest-fn-global.js";
import {
  hasInlineGlobalSetupExtension,
  validateJestGlobalHooks,
  VITEST_GLOBAL_SETUP_FILE,
} from "./jest-global-setup.js";
import { isSupportedModuleNameMapperEntry } from "./module-name-mapper.js";
import { coverageMigration } from "./coverage-settings.js";
import { discoverImplicitMocks } from "./implicit-mocks.js";
import {
  hasTestingLibraryDependency,
  jestConfigEnablesFakeTimers,
  sourceCallsUseFakeTimers,
  TESTING_LIBRARY_TIMERS_FILE,
} from "./testing-library-timers.js";
import { tsconfigHasJestTypes } from "./tsconfig-rewrite.js";
import { assertExactTestSelection, selectsTestFile } from "./test-selection.js";
import { findNonTestImportersOfTests } from "./test-import-guard.js";
import { resolveCatalogRange } from "./package-catalog.js";
import { pnpmWorkspaceDeclaresPackages } from "./pnpm-workspace.js";
import {
  isRecord,
  configGapRows,
  isRootTsconfig,
  isTsconfigFile,
  LOCKFILES,
  resolveConfiguredFile,
} from "./planning/common.js";
import { parsePackageTestScript } from "./planning/test-script.js";
import { assertSingleJestConfigFile } from "./planning/jest-config-files.js";
import { planJestProjectsMigration } from "./planning/projects.js";
import {
  discoverJestTransformFiles,
  discoverModuleNameMapperMocks,
  discoverTestDirectorySetup,
} from "./planning/setup-discovery.js";
import { jestReporterMigration } from "./planning/reporters.js";

export {
  testScriptInvokesJest,
  sameTestCommandHead,
  testScriptsRunSameJestCommand,
  parseTestScript,
  isJestClearCacheScript,
} from "./planning/common.js";
export { jestInvocationConfigs } from "./planning/jest-config-files.js";
export { inlineProjectConfig } from "./planning/projects.js";

export {
  moduleReferenceSpecifiers,
  resolveRelativeImport,
} from "./test-import-guard.js";

function dependencyVersion(
  packageJson: Record<string, unknown>,
  name: string,
): string | null {
  for (const key of ["dependencies", "devDependencies"]) {
    const dependencies = packageJson[key];
    if (isRecord(dependencies) && typeof dependencies[name] === "string") {
      return dependencies[name];
    }
  }
  return null;
}

function supportedJestVersion(version: string | null): boolean {
  if (version === null) {
    return false;
  }
  return /(?:^|\D)(27|28|29|30)(?:\D|$)/.test(version);
}

function hasWorkspaceShape(packageJson: Record<string, unknown>): boolean {
  return (
    "workspaces" in packageJson || "lerna" in packageJson || "nx" in packageJson
  );
}

function matchesTestFile(
  relativePath: string,
  config: JestConfigInfo,
): boolean {
  return selectsTestFile(relativePath, config);
}

function packageDeclaresJestFamily(
  packageJson: Record<string, unknown>,
): boolean {
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    const dependencies = packageJson[field];
    if (!isRecord(dependencies)) continue;
    for (const name of Object.keys(dependencies)) {
      if (
        name === "jest" ||
        name === "ts-jest" ||
        name === "@types/jest" ||
        name.startsWith("@jest/") ||
        name.startsWith("jest-environment-")
      ) {
        return true;
      }
    }
  }
  return false;
}

async function workspacePackageDeclaresJestFamily(
  repoRoot: string,
  files: readonly string[],
): Promise<boolean> {
  for (const file of files) {
    if (
      file === "package.json" ||
      path.posix.basename(file) !== "package.json" ||
      file.split("/").includes("node_modules")
    ) {
      continue;
    }
    const text = await readTextIfExists(path.join(repoRoot, file));
    if (text === null) continue;
    try {
      if (
        packageDeclaresJestFamily(JSON.parse(text) as Record<string, unknown>)
      ) {
        return true;
      }
    } catch {
      // An unreadable package manifest is not evidence of root ownership.
    }
  }
  return false;
}

function isYarnPnp(files: readonly string[], yarnrc: string | null): boolean {
  return (
    files.includes(".pnp.cjs") ||
    files.includes(".pnp.loader.mjs") ||
    /nodeLinker:\s*pnp/.test(yarnrc ?? "")
  );
}

export async function planMigration(
  repoRoot: string,
  options?: {
    ciCoverage?: boolean;
    minCiNodeMajor?: number;
    nodeBelowVitest5?: string;
    evaluateComputedConfigs?: boolean;
  },
): Promise<Plan> {
  const packagePath = path.join(repoRoot, "package.json");
  const packageText = await readTextIfExists(packagePath);
  if (packageText === null) {
    throw new Refusal("out-of-scope", "package.json is missing");
  }
  const packageJson = JSON.parse(packageText) as Record<string, unknown>;
  const files = await listFilesRecursive(repoRoot);
  const fileSet = new Set(files);

  const yarnrc = await readTextIfExists(path.join(repoRoot, ".yarnrc.yml"));
  if (isYarnPnp(files, yarnrc)) {
    throw new Refusal("out-of-scope", "Yarn Plug'n'Play is out of scope");
  }
  const pnpmWorkspaceText = fileSet.has("pnpm-workspace.yaml")
    ? await readTextIfExists(path.join(repoRoot, "pnpm-workspace.yaml"))
    : null;
  const workspaceShape =
    hasWorkspaceShape(packageJson) ||
    (pnpmWorkspaceText !== null &&
      pnpmWorkspaceDeclaresPackages(pnpmWorkspaceText));
  const unsupportedWorkspaceShape =
    fileSet.has("lerna.json") || fileSet.has("nx.json");

  const rootTsconfigs = files.filter(isRootTsconfig);

  const declaredJestVersion = dependencyVersion(packageJson, "jest");
  const jestVersion =
    declaredJestVersion === null
      ? null
      : resolveCatalogRange(repoRoot, "jest", declaredJestVersion);
  if (!supportedJestVersion(jestVersion)) {
    throw new Refusal(
      "out-of-scope",
      `Jest dependency must be version 27 to 30; found ${jestVersion ?? "none"}`,
    );
  }

  const scriptsValue = packageJson.scripts;
  const scripts = isRecord(scriptsValue) ? scriptsValue : {};
  const testScriptValue = scripts.test;
  const testScript =
    typeof testScriptValue === "string" ? testScriptValue : undefined;
  const parsedTestCommand = parsePackageTestScript(testScript, scripts);
  const config = await readJestConfig(
    repoRoot,
    parsedTestCommand.jestConfigFile,
    {
      allowComputed: options?.evaluateComputedConfigs !== true,
      evaluateComputed: options?.evaluateComputedConfigs === true,
    },
  );
  const jestCoexist = await assertSingleJestConfigFile(
    repoRoot,
    scripts,
    parsedTestCommand,
    config,
    files,
    config.computedAtRuntime === true &&
      options?.evaluateComputedConfigs !== true,
  );
  if (workspaceShape || unsupportedWorkspaceShape) {
    const rootOwnedProjects =
      workspaceShape &&
      !unsupportedWorkspaceShape &&
      dependencyVersion(packageJson, "jest") !== null &&
      Array.isArray(config.raw.projects) &&
      !(await workspacePackageDeclaresJestFamily(repoRoot, files));
    if (!rootOwnedProjects) {
      throw new Refusal(
        "out-of-scope",
        "this is a workspace whose packages own their Jest setup; run parallel-blitz in one package, for example `parallel-blitz packages/core`",
      );
    }
    return planJestProjectsMigration(
      repoRoot,
      packageJson,
      files,
      fileSet,
      rootTsconfigs,
      parsedTestCommand,
      config,
      options,
    );
  }
  if (config.raw.projects !== undefined) {
    throw new Refusal(
      "unsupported-config",
      "Jest projects are supported only for root-owned workspace migrations",
    );
  }
  assertJestConfigKeysSupported(config.raw, { rootDir: config.rootDir });
  const jestGlobals = primitiveJestGlobals(config.raw);
  if (jestGlobals.length > 0 && fileSet.has(JEST_GLOBALS_FILE)) {
    throw new Refusal(
      "unsupported-config",
      `${JEST_GLOBALS_FILE} already exists`,
    );
  }
  const jestGlobalHooks = await validateJestGlobalHooks(
    repoRoot,
    fileSet,
    config.raw,
    config.rootDir,
  );
  const implicitMocks = discoverImplicitMocks(files, packageJson, config.raw);
  for (const [key, value] of Object.entries(config.moduleNameMapper)) {
    if (isSupportedModuleNameMapperEntry(key, value)) {
      continue;
    }
    throw new Refusal(
      "unsupported-config",
      `moduleNameMapper entry is not a plain alias: ${key}`,
    );
  }
  assertExactTestSelection(config, files);
  const tests = files.filter((file) => matchesTestFile(file, config)).sort();
  let testsUseFakeTimers = false;
  for (const test of tests) {
    const source = await readTextIfExists(path.join(repoRoot, test));
    if (source !== null && sourceCallsUseFakeTimers(source, test)) {
      testsUseFakeTimers = true;
      break;
    }
  }
  const useTestingLibraryTimers =
    hasTestingLibraryDependency(packageJson) &&
    (testsUseFakeTimers || jestConfigEnablesFakeTimers(config.raw)) &&
    !fileSet.has(TESTING_LIBRARY_TIMERS_FILE);
  let setupNeedsJestFnGlobal = false;
  for (const specifier of [
    ...config.setupFiles,
    ...config.setupFilesAfterEnv,
  ]) {
    const status = await setupPackageJestFnStatus(repoRoot, specifier);
    if (status === "needs" || status === "unresolved") {
      setupNeedsJestFnGlobal = true;
      break;
    }
  }
  const useJestFnGlobal =
    setupNeedsJestFnGlobal && !fileSet.has(JEST_FN_GLOBAL_FILE);

  const setup = new Set<string>();
  for (const configured of [
    ...config.setupFiles,
    ...config.setupFilesAfterEnv,
  ]) {
    const resolved = resolveConfiguredFile(
      repoRoot,
      config.rootDir,
      configured,
    );
    if (resolved !== null && fileSet.has(resolved)) {
      setup.add(resolved);
    }
  }

  const moduleNameMapperMocks = await discoverModuleNameMapperMocks(
    repoRoot,
    fileSet,
    config,
    tests,
    setup,
  );
  for (const helper of moduleNameMapperMocks) {
    setup.add(helper);
  }

  for (const helper of await discoverTestDirectorySetup(
    repoRoot,
    fileSet,
    tests,
    packageJson,
    setup,
    moduleNameMapperMocks,
  )) {
    setup.add(helper);
  }

  const snapshots = files.filter((file) => file.endsWith(".snap")).sort();
  const configFiles = new Set<string>();
  if (config.configPath !== null && config.configPath !== "package.json") {
    configFiles.add(config.configPath);
  }
  configFiles.add("vitest.config.mjs");
  if (implicitMocks.length > 0) {
    configFiles.add("vitest.mocks.mjs");
  }
  if (useTestingLibraryTimers) {
    configFiles.add(TESTING_LIBRARY_TIMERS_FILE);
  }
  if (useJestFnGlobal) {
    configFiles.add(JEST_FN_GLOBAL_FILE);
  }
  if (jestGlobals.length > 0) {
    configFiles.add(JEST_GLOBALS_FILE);
  }
  if (
    jestGlobalHooks.setup !== undefined ||
    jestGlobalHooks.teardown !== undefined
  ) {
    configFiles.add(VITEST_GLOBAL_SETUP_FILE);
    if (
      jestGlobalHooks.setup !== undefined &&
      jestGlobalHooks.teardown === undefined &&
      hasInlineGlobalSetupExtension(jestGlobalHooks.setup)
    ) {
      configFiles.add(jestGlobalHooks.setup);
    }
  }
  for (const tsconfig of rootTsconfigs) {
    configFiles.add(tsconfig);
  }
  for (const tsconfig of files.filter(
    (file) => isTsconfigFile(file) && !isRootTsconfig(file),
  )) {
    const text = await readTextIfExists(path.join(repoRoot, tsconfig));
    if (text !== null && tsconfigHasJestTypes(text)) {
      configFiles.add(tsconfig);
    }
  }

  const jestTransformFiles = await discoverJestTransformFiles(
    repoRoot,
    files,
    fileSet,
    config,
    tests,
    setup,
  );
  assertJestConfigKeysSupported(config.raw, {
    rootDir: config.rootDir,
    jestTransformFiles,
  });
  for (const transformFile of jestTransformFiles) {
    configFiles.add(transformFile);
  }

  const nonTestImporter = await findNonTestImportersOfTests({
    repoRoot,
    files,
    tests: new Set(tests),
    exempt: new Set([...setup, ...configFiles]),
  });
  if (nonTestImporter !== null) {
    throw new Refusal(
      "out-of-scope",
      `${nonTestImporter.importer} imports the test file ${nonTestImporter.test}; something other than Jest consumes the test files (for example a browser test bundle), and migrating them would break it`,
    );
  }

  const meta = new Set<string>(["package.json"]);
  for (const lockfile of LOCKFILES) {
    if (fileSet.has(lockfile)) {
      meta.add(lockfile);
    }
  }

  const reporterMigration = jestReporterMigration(
    packageJson,
    parsedTestCommand,
    config.raw,
  );
  const commandWithJunit =
    reporterMigration.junitOutputFile === undefined
      ? parsedTestCommand
      : {
          ...parsedTestCommand,
          junitOutputFile: reporterMigration.junitOutputFile,
        };
  const siblingCoverageScript = Object.entries(scripts).some(
    ([name, value]) =>
      name !== "test" &&
      name !== parsedTestCommand.script &&
      typeof value === "string" &&
      value.trim() === "jest --coverage",
  );
  const commandWithForceExit =
    config.raw.forceExit === true && commandWithJunit.forceExit !== true
      ? { ...commandWithJunit, forceExit: true }
      : commandWithJunit;
  const testCommand =
    options?.ciCoverage === true || siblingCoverageScript
      ? { ...commandWithForceExit, ciCoverage: true }
      : commandWithForceExit;
  coverageMigration(
    config.raw,
    testCommand,
    repoRoot,
    config.collectCoverageWhen,
  );

  return {
    testCommand,
    editable: {
      tests,
      setup: [...setup].sort(),
      snapshots,
      config: [...configFiles].sort(),
      meta: [...meta].sort(),
    },
    ...(reporterMigration.reporters === undefined
      ? {}
      : { vitestReporters: reporterMigration.reporters }),
    ...(reporterMigration.notices.length === 0
      ? {}
      : { reporterNotices: reporterMigration.notices }),
    ...(jestTransformFiles.length === 0 ? {} : { jestTransformFiles }),
    ...(options?.minCiNodeMajor === undefined
      ? {}
      : { minCiNodeMajor: options.minCiNodeMajor }),
    ...(options?.nodeBelowVitest5 === undefined
      ? {}
      : { nodeBelowVitest5: options.nodeBelowVitest5 }),
    ...(config.computedAtRuntime === true && config.configPath !== null
      ? { computedJestConfig: config.configPath }
      : {}),
    ...(jestCoexist === undefined ? {} : { jestCoexist }),
    ...configGapRows([config]),
  };
}
