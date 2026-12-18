import { promises as fs } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import jscodeshift from "jscodeshift";
import {
  createSourceFile,
  flattenDiagnosticMessageText,
  isAwaitExpression,
  isClassStaticBlockDeclaration,
  isPropertyDeclaration,
  ScriptTarget,
  SyntaxKind,
  type Diagnostic,
  type FunctionLikeDeclaration,
  type Node,
} from "typescript";
import { Refusal } from "../../contracts/index.js";
import type { Plan } from "../../contracts/index.js";
import {
  listFilesRecursive,
  normalizeRelativePath,
  pathExists,
  readTextIfExists,
  removeIfExists,
  toPosixPath,
  writeTextIfChanged,
} from "./fs-utils.js";
import { coverageMigration } from "./coverage-settings.js";
import {
  repoAllowsExplicitAny,
  repoEnablesDefaultSortImports,
} from "./sort-imports.js";
import {
  resolveCatalogRange,
  vitestRangeMajor,
  workspaceVitestRange,
} from "./package-catalog.js";
import {
  jestMajorVersion,
  readJestConfig,
  type JestConfigInfo,
} from "./jest-config.js";
import { patchOptionalCatchBindings } from "./optional-catch.js";
import { planMigration } from "./plan.js";
import { discoverImplicitMocks, implicitMocksFile } from "./implicit-mocks.js";
import {
  JEST_FN_GLOBAL_FILE,
  jestFnGlobalFile,
  setupPackageJestFnStatus,
} from "./jest-fn-global.js";
import {
  TESTING_LIBRARY_TIMERS_FILE,
  testingLibraryTimersFile,
} from "./testing-library-timers.js";
import {
  JEST_GLOBALS_FILE,
  jestGlobalsFile,
  primitiveJestGlobals,
} from "./jest-globals.js";
import {
  validateJestGlobalHooks,
  VITEST_GLOBAL_SETUP_FILE,
  inlineGlobalSetupSource,
  vitestGlobalSetupFile,
} from "./jest-global-setup.js";
import {
  classifyModuleNameMapperEntry,
  plainAliases,
  type AliasTarget,
} from "./module-name-mapper.js";
import { createJestModuleSpecifierResolver } from "./module-specifier-resolution.js";
import {
  rewriteSnapshotWithTestIdentities,
  snapshotTestPath,
} from "./snapshot-transform.js";
import { transformTestSource } from "./text-transform.js";
import type { CommunityRule } from "./text-transform.js";
import {
  addWritableImportCopies,
  rewriteBuiltinRequireSpies,
} from "./writable-imports.js";
import {
  collectSpecifiers,
  DEPENDENCY_FIELDS,
  TEST_EXTENSIONS,
} from "./undeclared.js";
import {
  isRecord,
  jestTypesReferenceOutsideMigration,
  listReferenceScanFiles,
  packageJsonDependencyVersion,
  packageJsonHasDependency,
  planUsesJsdomEnvironmentDocblock,
  scriptKindFor,
  VITEST_VERSION,
} from "./apply/common.js";
import {
  collectRepoBuiltinImportFacts,
  defaultExportMockTargetsForFile,
  defaultImportedMockTargetsForFile,
} from "./apply/repo-facts.js";
import { applyJestProjectsDeterministic } from "./apply/projects.js";
import { generateVitestConfig } from "./apply/vitest-config.js";
import { rewritePackageJson } from "./apply/package-json.js";
import {
  rewriteTsconfigTypes,
  tsconfigHasTypeRoots,
} from "./apply/tsconfig-types.js";

const j = jscodeshift.withParser("tsx");

const DEFAULT_MODULE_FILE_EXTENSIONS = [
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "json",
];

function plainRelativeModulePath(value: string): string | null {
  const relative = toPosixPath(value).replace(/\/+$/u, "");
  if (
    relative === "" ||
    relative.startsWith("/") ||
    /^[A-Za-z]:\//u.test(relative) ||
    relative.includes("<rootDir>") ||
    relative.split("/").includes("..")
  ) {
    return null;
  }
  return path.posix.normalize(relative).replace(/\/+$/u, "");
}

function stripModulePathsPrefix(value: string): string {
  if (value.startsWith("<rootDir>/")) {
    return value.slice("<rootDir>/".length);
  }
  if (value.startsWith("./")) {
    return value.slice(2);
  }
  return value;
}

async function isDirectory(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isDirectory();
  } catch {
    return false;
  }
}

function declaredDependencyNames(
  packageJson: Record<string, unknown>,
): Set<string> {
  const declared = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = packageJson[field];
    if (isRecord(dependencies)) {
      for (const name of Object.keys(dependencies)) declared.add(name);
    } else if (Array.isArray(dependencies)) {
      for (const name of dependencies) {
        if (typeof name === "string") declared.add(name);
      }
    }
  }
  return declared;
}

async function resolveModuleDirectoryName(
  repoRoot: string,
  directory: string,
  name: string,
  extensions: readonly string[],
): Promise<string | null> {
  const base = path.join(repoRoot, directory, name);
  if (await isDirectory(base)) {
    return path.posix.join(directory, name);
  }
  for (const extension of extensions) {
    if (await pathExists(`${base}.${extension}`)) {
      return path.posix.join(directory, name);
    }
  }
  return null;
}

async function moduleDirectoryAliases(
  repoRoot: string,
  config: JestConfigInfo,
): Promise<Record<string, AliasTarget>> {
  const searchDirectories: string[] = [];
  const seenDirectories = new Set<string>();
  const addSearchDirectory = (value: string): void => {
    const relative = plainRelativeModulePath(value);
    if (
      relative !== null &&
      relative !== "node_modules" &&
      !seenDirectories.has(relative)
    ) {
      seenDirectories.add(relative);
      searchDirectories.push(relative);
    }
  };
  for (const entry of config.moduleDirectories) {
    addSearchDirectory(entry);
  }
  for (const entry of config.modulePaths) {
    addSearchDirectory(stripModulePathsPrefix(entry));
  }

  const existingDirectories: string[] = [];
  for (const directory of searchDirectories) {
    if (await isDirectory(path.join(repoRoot, directory))) {
      existingDirectories.push(directory);
    }
  }
  if (existingDirectories.length === 0) {
    return {};
  }

  const packageText = await readTextIfExists(
    path.join(repoRoot, "package.json"),
  );
  const packageJson =
    packageText === null
      ? {}
      : (JSON.parse(packageText) as Record<string, unknown>);
  const declared = declaredDependencyNames(packageJson);
  const mapped = plainAliases(config.moduleNameMapper);
  const regexMapperKeys = Object.entries(config.moduleNameMapper)
    .filter(([key, value]) => {
      const kind = classifyModuleNameMapperEntry(key, value);
      return kind === "legacy-regex" || kind === "regex";
    })
    .map(([key]) => new RegExp(key));
  const builtins = new Set(builtinModules);
  const candidates = new Set<string>();
  for (const relative of await listFilesRecursive(repoRoot)) {
    const extension = path.posix.extname(relative);
    if (!TEST_EXTENSIONS.has(extension) || relative.endsWith(".d.ts")) {
      continue;
    }
    const source = await readTextIfExists(path.join(repoRoot, relative));
    if (source === null) {
      continue;
    }
    for (const specifier of collectSpecifiers(source, relative)) {
      if (
        specifier.startsWith(".") ||
        specifier.startsWith("/") ||
        specifier.startsWith("node:") ||
        specifier.startsWith("@")
      ) {
        continue;
      }
      const name = specifier.split("/")[0];
      if (
        name === undefined ||
        name === "" ||
        builtins.has(name) ||
        declared.has(name) ||
        Object.prototype.hasOwnProperty.call(mapped, name) ||
        regexMapperKeys.some((regex) => regex.test(specifier))
      ) {
        continue;
      }
      candidates.add(name);
    }
  }

  const extensions =
    config.moduleFileExtensions.length === 0
      ? DEFAULT_MODULE_FILE_EXTENSIONS
      : config.moduleFileExtensions;
  const aliases: Record<string, AliasTarget> = {};
  for (const name of [...candidates].sort()) {
    if (await pathExists(path.join(repoRoot, "node_modules", name))) {
      continue;
    }
    for (const directory of existingDirectories) {
      const target = await resolveModuleDirectoryName(
        repoRoot,
        directory,
        name,
        extensions,
      );
      if (target !== null) {
        aliases[name] = { value: target, kind: "path" };
        break;
      }
    }
  }
  return aliases;
}

const TEST_GLOBAL_NAMES = new Set([
  "afterAll",
  "afterEach",
  "beforeAll",
  "beforeEach",
  "describe",
  "expect",
  "it",
  "jest",
  "test",
  "vi",
]);

interface AstNodeLike {
  readonly type?: string;
  readonly name?: string;
  readonly computed?: boolean;
  readonly property?: AstNodeLike;
  readonly key?: AstNodeLike;
}

interface IdentifierPathLike {
  readonly node: AstNodeLike;
  readonly parent?: { readonly node: AstNodeLike };
  readonly scope?: { lookup(name: string): unknown };
}

function identifierIsReference(path: IdentifierPathLike): boolean {
  const parent = path.parent?.node;
  if (
    parent?.type === "MemberExpression" &&
    parent.property === path.node &&
    parent.computed !== true
  ) {
    return false;
  }
  if (
    parent?.type !== undefined &&
    [
      "ObjectProperty",
      "Property",
      "ClassProperty",
      "PropertyDefinition",
    ].includes(parent.type) &&
    parent.key === path.node &&
    parent.computed !== true
  ) {
    return false;
  }
  return true;
}

function testGlobalReferenceScan(source: string): {
  readonly any: boolean;
  readonly uncovered: boolean;
} {
  try {
    const root = j(source);
    patchOptionalCatchBindings(root);
    let any = false;
    let uncovered = false;
    root.find(j.Identifier).forEach((path: IdentifierPathLike) => {
      const name = path.node.name;
      if (
        name === undefined ||
        !TEST_GLOBAL_NAMES.has(name) ||
        !identifierIsReference(path)
      ) {
        return;
      }
      any = true;
      if (path.scope?.lookup(name) == null) uncovered = true;
    });
    return { any, uncovered };
  } catch {
    return { any: true, uncovered: true };
  }
}

function resolveConfiguredPath(
  rootDir: string,
  configured: string,
): string | null {
  let value = configured;
  if (value.startsWith("<rootDir>")) value = value.slice("<rootDir>".length);
  if (value.startsWith("./")) value = value.slice(2);
  if (value.startsWith("/")) value = value.slice(1);
  const base =
    rootDir === "."
      ? ""
      : normalizeRelativePath(rootDir.replace(/^<rootDir>\/?/, ""));
  const relative = normalizeRelativePath(path.posix.join(base, value));
  return relative.includes("..") ? null : relative;
}

function barePackageSpecifier(value: string): boolean {
  return (
    !value.startsWith("<rootDir>") &&
    !value.startsWith("./") &&
    !value.startsWith("../") &&
    !value.startsWith("/") &&
    value !== "." &&
    value !== ".."
  );
}

async function configuredSetupsReferenceTestGlobals(
  repoRoot: string,
  config: JestConfigInfo,
): Promise<boolean> {
  const configured = [...config.setupFiles, ...config.setupFilesAfterEnv];
  for (const key of ["globalSetup", "globalTeardown"]) {
    if (typeof config.raw[key] === "string") configured.push(config.raw[key]);
  }
  for (const value of configured) {
    const relative = resolveConfiguredPath(config.rootDir, value);
    if (relative !== null) {
      const source = await readTextIfExists(path.join(repoRoot, relative));
      if (source !== null) {
        if (testGlobalReferenceScan(source).any) return true;
        continue;
      }
    }
    if (barePackageSpecifier(value)) {
      if (value === "@testing-library/jest-dom/vitest") continue;
    }
    return true;
  }
  return false;
}

function dependencyNames(packageJson: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  for (const key of DEPENDENCY_FIELDS) {
    const dependencies = packageJson[key];
    if (
      typeof dependencies !== "object" ||
      dependencies === null ||
      Array.isArray(dependencies)
    ) {
      continue;
    }
    for (const name of Object.keys(dependencies)) names.add(name);
  }
  return names;
}

async function repoImportsExactPackage(
  repoRoot: string,
  files: readonly string[],
  specifier: string,
): Promise<boolean> {
  for (const file of files) {
    const source = await readTextIfExists(path.join(repoRoot, file));
    if (
      source !== null &&
      collectSpecifiers(source, file).includes(specifier)
    ) {
      return true;
    }
  }
  return false;
}

function packageNeedsAmbientTestGlobals(
  packageJson: Record<string, unknown>,
  importsJestDomEntry: boolean,
): boolean {
  const names = dependencyNames(packageJson);
  if (
    names.has("jest-extended") ||
    names.has("jest-webextension-mock") ||
    names.has("jest-canvas-mock") ||
    importsJestDomEntry
  ) {
    return true;
  }
  return [...names].some(
    (name) =>
      name.startsWith("@testing-library/") &&
      name !== "@testing-library/jest-dom",
  );
}

function plannedVitestMajor(
  repoRoot: string,
  minCiNodeMajor: number | undefined,
): number | null {
  if (minCiNodeMajor === 18) return 3;
  const workspaceRange = workspaceVitestRange(repoRoot);
  if (workspaceRange !== null) {
    const resolved =
      workspaceRange === "catalog:"
        ? resolveCatalogRange(repoRoot, "vitest", workspaceRange)
        : workspaceRange;
    return vitestRangeMajor(resolved);
  }
  return vitestRangeMajor(VITEST_VERSION);
}

const DORNY_JEST_JUNIT_REPORTER_LINE =
  /^\s*reporter:\s*["']?jest-junit["']?\s*(#.*)?$/u;

function packageReferenceScanText(
  relative: string,
  text: string,
  packageName: string,
): string {
  if (
    packageName !== "jest-junit" ||
    !relative.startsWith(".github/workflows/") ||
    !text.includes("dorny/test-reporter")
  ) {
    return text;
  }
  return text
    .split(/\r?\n/u)
    .filter((line) => !DORNY_JEST_JUNIT_REPORTER_LINE.test(line))
    .join("\n");
}

async function packageReferenceRemains(
  repoRoot: string,
  filesRemovedByMigration: ReadonlySet<string>,
  packageName: string,
): Promise<boolean> {
  for (const relative of await listReferenceScanFiles(repoRoot)) {
    if (relative === "package.json" || filesRemovedByMigration.has(relative)) {
      continue;
    }
    const text = await readTextIfExists(path.join(repoRoot, relative));
    if (
      text !== null &&
      packageReferenceScanText(relative, text, packageName).includes(
        packageName,
      )
    ) {
      return true;
    }
  }
  return false;
}

const CONDITIONALLY_REMOVED_JEST_PACKAGES = [
  "@jest/globals",
  "@jest/types",
  "jest-circus",
  "jest-cli",
  "jest-environment-jsdom",
  "jest-environment-node",
  "jest-jasmine2",
  "jest-junit",
  "jest-watch-typeahead",
];

function isRuntimeFunctionLike(
  node: Node | undefined,
): node is FunctionLikeDeclaration {
  if (node === undefined) return false;
  switch (node.kind) {
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.MethodDeclaration:
    case SyntaxKind.GetAccessor:
    case SyntaxKind.SetAccessor:
    case SyntaxKind.Constructor:
    case SyntaxKind.FunctionExpression:
    case SyntaxKind.ArrowFunction:
      return true;
    default:
      return false;
  }
}

function parentOf(node: Node): Node | undefined {
  return (node as { parent?: Node }).parent;
}

function parseErrorFor(file: string, source: string): string | null {
  const kind = scriptKindFor(file);
  if (kind === null) return null;
  const parsed = createSourceFile(
    file,
    source,
    ScriptTarget.ESNext,
    true,
    kind,
  );
  const diagnostics =
    (parsed as { parseDiagnostics?: readonly Diagnostic[] }).parseDiagnostics ??
    [];
  const diagnostic = diagnostics[0];
  if (diagnostic !== undefined) {
    return flattenDiagnosticMessageText(diagnostic.messageText, " ");
  }
  const isAsync = (fn: FunctionLikeDeclaration): boolean =>
    fn.modifiers?.some(
      (modifier) => modifier.kind === SyntaxKind.AsyncKeyword,
    ) ?? false;
  const nearestFunction = (node: Node): FunctionLikeDeclaration | undefined => {
    let current = parentOf(node);
    while (current !== undefined) {
      if (isRuntimeFunctionLike(current)) return current;
      current = parentOf(current);
    }
    return undefined;
  };
  const inClassFieldOrStaticBlock = (node: Node): boolean => {
    let current = parentOf(node);
    while (current !== undefined) {
      if (
        isClassStaticBlockDeclaration(current) ||
        isPropertyDeclaration(current)
      ) {
        return true;
      }
      if (isRuntimeFunctionLike(current)) return false;
      current = parentOf(current);
    }
    return false;
  };
  const visit = (node: Node): boolean => {
    if (isAwaitExpression(node)) {
      const fn = nearestFunction(node);
      if (
        (fn !== undefined && !isAsync(fn)) ||
        (fn === undefined && inClassFieldOrStaticBlock(node))
      ) {
        return true;
      }
    }
    return node.getChildren().some(visit);
  };
  return visit(parsed) ? "await inside a synchronous function" : null;
}

function isTestOrSetup(file: string, plan: Plan): boolean {
  return (
    plan.editable.tests.includes(file) || plan.editable.setup.includes(file)
  );
}

async function globalSetupOnlyInJestConfig(
  repoRoot: string,
  files: readonly string[],
  target: string,
  config: JestConfigInfo,
): Promise<boolean> {
  const basename = path.posix.basename(target);
  const needles = [target, `./${target}`, `<rootDir>/${target}`, basename];
  for (const relative of files) {
    if (relative === target) continue;
    if (/\.(?:md|mdx|rst|txt)$/u.test(relative)) continue;
    const isPackage = relative === "package.json";
    const isConfig =
      config.configPath !== null && relative === config.configPath;
    if (isConfig || (isPackage && config.configPath === "package.json")) {
      continue;
    }
    const source = await readTextIfExists(path.join(repoRoot, relative));
    if (source !== null && needles.some((needle) => source.includes(needle))) {
      return false;
    }
  }
  return true;
}

export async function applyDeterministic(
  repoRoot: string,
  plan: Plan,
  options: { readonly communityRules?: readonly CommunityRule[] } = {},
): Promise<{
  codemod: string[];
  pattern: string[];
  needsRepair: string[];
  notices: string[];
}> {
  const codemod = new Set<string>();
  const pattern = new Set<string>();
  const needsRepair = new Set<string>();
  const notices = new Set<string>();
  for (const notice of plan.reporterNotices ?? []) {
    notices.add(notice);
  }

  if (plan.testCommand.forceExit === true) {
    notices.add(
      "Dropped Jest --forceExit; Vitest run mode exits by itself after teardownTimeout.",
    );
  }
  if (
    plan.computedJestConfig !== undefined &&
    (await pathExists(path.join(repoRoot, plan.computedJestConfig)))
  ) {
    const computedConfigFile = plan.computedJestConfig;
    plan = await planMigration(repoRoot, {
      ...(plan.testCommand.ciCoverage === true ? { ciCoverage: true } : {}),
      ...(plan.minCiNodeMajor === undefined
        ? {}
        : { minCiNodeMajor: plan.minCiNodeMajor }),
      evaluateComputedConfigs: true,
    });
    notices.add(
      `Jest config ${computedConfigFile} is computed at runtime; its evaluated values were written into vitest.config.mjs.`,
    );
  }
  if (plan.jestCoexist !== undefined) {
    notices.add(
      `Coexist mode: ${plan.jestCoexist.secondaryScript} (${plan.jestCoexist.secondaryCommand}) stays on Jest; Jest packages and ${plan.jestCoexist.primaryConfig} are kept; the old test command is kept as test:jest.`,
    );
  }
  let testGlobalsExplicitlyCovered = true;
  const jestConfigFile = plan.testCommand.jestConfigFile;
  const config = await readJestConfig(
    repoRoot,
    jestConfigFile !== undefined &&
      (await pathExists(path.join(repoRoot, jestConfigFile)))
      ? jestConfigFile
      : undefined,
    { evaluateComputed: plan.computedJestConfig !== undefined },
  );
  const jestMajor = jestMajorVersion(config.jestVersion);
  if (jestMajor !== null && jestMajor < 29) {
    notices.add(
      `Jest ${String(jestMajor)} is older than the versions Parallel Blitz is tuned for (29 and 30); the gates show whether the migration matches.`,
    );
  }
  const sortImports = await repoEnablesDefaultSortImports(repoRoot);
  const explicitAnyAllowed = await repoAllowsExplicitAny(repoRoot);
  const files = await listFilesRecursive(repoRoot);
  const fileSet = new Set(files);
  const repoBuiltinImportFacts = await collectRepoBuiltinImportFacts(
    repoRoot,
    files,
    fileSet,
  );
  const resolveModuleSpecifier = createJestModuleSpecifierResolver(
    repoRoot,
    config.rootDir,
    config.moduleNameMapper,
    fileSet,
  );
  const vitestConfigPath = path.join(repoRoot, "vitest.config.mjs");
  const directoryAliases: Record<string, AliasTarget> = (await pathExists(
    vitestConfigPath,
  ))
    ? {}
    : await moduleDirectoryAliases(repoRoot, config);
  const migrationPackageText = await readTextIfExists(
    path.join(repoRoot, "package.json"),
  );
  const migrationPackageJson =
    migrationPackageText === null
      ? {}
      : (JSON.parse(migrationPackageText) as Record<string, unknown>);
  const declaredTypeScriptVersion = packageJsonDependencyVersion(
    migrationPackageJson,
    "typescript",
  );
  const typescriptVersion =
    declaredTypeScriptVersion === null
      ? null
      : resolveCatalogRange(repoRoot, "typescript", declaredTypeScriptVersion);

  for (const relative of [...plan.editable.tests, ...plan.editable.setup]) {
    if (!isTestOrSetup(relative, plan)) {
      continue;
    }
    const absolute = path.join(repoRoot, relative);
    const input = await readTextIfExists(absolute);
    if (input === null) {
      continue;
    }
    const defaultExportMockTargets = await defaultExportMockTargetsForFile(
      repoRoot,
      relative,
      input,
      fileSet,
    );
    const defaultImportedMockTargets = await defaultImportedMockTargetsForFile(
      repoRoot,
      relative,
      input,
      fileSet,
      repoBuiltinImportFacts.defaultImportedLocalFiles,
    );
    const result = transformTestSource(input, relative, {
      ...(options.communityRules === undefined
        ? {}
        : { communityRules: options.communityRules }),
      sortImports,
      explicitAnyAllowed,
      defaultExportMockTargets,
      defaultImportedBuiltins: repoBuiltinImportFacts.defaultImportedBuiltins,
      defaultImportedMockTargets,
      defaultImportedPackages: repoBuiltinImportFacts.defaultImportedPackages,
      builtinSpecifiers: repoBuiltinImportFacts.builtinSpecifiers,
      typescriptVersion,
      setupFile: plan.editable.setup.includes(relative),
      jestMockExtendedDeclared: packageJsonHasDependency(
        migrationPackageJson,
        "jest-mock-extended",
      ),
      resolveModuleSpecifier,
    });
    for (const notice of result.notices) notices.add(notice);
    let output = plan.editable.tests.includes(relative)
      ? await addWritableImportCopies(
          rewriteBuiltinRequireSpies(result.out, relative),
          repoRoot,
          relative,
        )
      : result.out;
    const blocked = [...result.blocked];
    if (parseErrorFor(relative, input) === null) {
      const outputParseError = parseErrorFor(relative, output);
      if (outputParseError !== null) {
        output = input;
        blocked.push(`generated output does not parse: ${outputParseError}`);
      }
    }
    if (await writeTextIfChanged(absolute, output)) {
      codemod.add(relative);
    }
    if (plan.editable.tests.includes(relative)) {
      const scan = testGlobalReferenceScan(output);
      if (scan.uncovered) {
        testGlobalsExplicitlyCovered = false;
      }
    }
    if (result.pattern) {
      pattern.add(relative);
    }
    if (blocked.length > 0) {
      needsRepair.add(relative);
    }
  }

  for (const relative of plan.editable.snapshots) {
    const absolute = path.join(repoRoot, relative);
    const input = await readTextIfExists(absolute);
    if (input === null) {
      continue;
    }
    const testRelative = snapshotTestPath(relative);
    const testInput =
      testRelative === null
        ? null
        : await readTextIfExists(path.join(repoRoot, testRelative));
    if (testRelative === null || testInput === null) {
      needsRepair.add(relative);
      continue;
    }
    const result = rewriteSnapshotWithTestIdentities(input, testInput);
    let output = result.out;
    const blocked = [...result.blocked];
    if (parseErrorFor(relative, input) === null) {
      const outputParseError = parseErrorFor(relative, output);
      if (outputParseError !== null) {
        output = input;
        blocked.push(`generated output does not parse: ${outputParseError}`);
      }
    }
    if (await writeTextIfChanged(absolute, output)) {
      codemod.add(relative);
    }
    if (result.pattern) {
      pattern.add(relative);
    }
    if (blocked.length > 0) {
      needsRepair.add(
        plan.editable.tests.includes(testRelative) ? testRelative : relative,
      );
    }
  }

  if (plan.jestProjects !== undefined) {
    return applyJestProjectsDeterministic(
      repoRoot,
      plan,
      codemod,
      pattern,
      needsRepair,
      notices,
    );
  }

  const packagePath = path.join(repoRoot, "package.json");
  const packageText = await readTextIfExists(packagePath);
  const packageForMocks =
    packageText === null
      ? {}
      : (JSON.parse(packageText) as Record<string, unknown>);
  const hasImplicitMocks = plan.editable.config.includes("vitest.mocks.mjs");
  const hasJestGlobals = plan.editable.config.includes(JEST_GLOBALS_FILE);
  const hasGlobalSetup = plan.editable.config.includes(
    VITEST_GLOBAL_SETUP_FILE,
  );
  const testingLibraryTimersPath = path.join(
    repoRoot,
    TESTING_LIBRARY_TIMERS_FILE,
  );
  const hasTestingLibraryTimers =
    plan.editable.config.includes(TESTING_LIBRARY_TIMERS_FILE) &&
    !(await pathExists(testingLibraryTimersPath));
  const jestFnGlobalPath = path.join(repoRoot, JEST_FN_GLOBAL_FILE);
  let setupNeedsJestFnGlobal = false;
  for (const specifier of [
    ...config.setupFiles,
    ...config.setupFilesAfterEnv,
  ]) {
    if ((await setupPackageJestFnStatus(repoRoot, specifier)) === "needs") {
      setupNeedsJestFnGlobal = true;
      break;
    }
  }
  const hasJestFnGlobal =
    plan.editable.config.includes(JEST_FN_GLOBAL_FILE) &&
    setupNeedsJestFnGlobal &&
    !(await pathExists(jestFnGlobalPath));
  const implicitMocksPath = path.join(repoRoot, "vitest.mocks.mjs");
  let implicitMocks: Awaited<ReturnType<typeof discoverImplicitMocks>> = [];
  if (hasImplicitMocks && !(await pathExists(implicitMocksPath))) {
    implicitMocks = discoverImplicitMocks(files, packageForMocks, config.raw);
    if (
      await writeTextIfChanged(
        implicitMocksPath,
        implicitMocksFile(implicitMocks),
      )
    ) {
      codemod.add("vitest.mocks.mjs");
    }
  }
  if (
    hasTestingLibraryTimers &&
    (await writeTextIfChanged(
      testingLibraryTimersPath,
      testingLibraryTimersFile(),
    ))
  ) {
    codemod.add(TESTING_LIBRARY_TIMERS_FILE);
  }
  if (
    hasJestFnGlobal &&
    (await writeTextIfChanged(jestFnGlobalPath, jestFnGlobalFile()))
  ) {
    codemod.add(JEST_FN_GLOBAL_FILE);
  }
  const jestGlobalsPath = path.join(repoRoot, JEST_GLOBALS_FILE);
  if (
    hasJestGlobals &&
    !(await pathExists(jestGlobalsPath)) &&
    (await writeTextIfChanged(
      jestGlobalsPath,
      jestGlobalsFile(primitiveJestGlobals(config.raw)),
    ))
  ) {
    codemod.add(JEST_GLOBALS_FILE);
  }
  const vitestGlobalSetupPath = path.join(repoRoot, VITEST_GLOBAL_SETUP_FILE);
  if (hasGlobalSetup && !(await pathExists(vitestGlobalSetupPath))) {
    const hooks = await validateJestGlobalHooks(
      repoRoot,
      new Set(files),
      config.raw,
      config.rootDir,
    );
    let contents = vitestGlobalSetupFile(hooks);
    let inlinedSetup: string | null = null;
    if (hooks.setup !== undefined && hooks.teardown === undefined) {
      const source = await readTextIfExists(path.join(repoRoot, hooks.setup));
      const inline =
        source === null ? null : inlineGlobalSetupSource(hooks.setup, source);
      if (
        inline !== null &&
        (await globalSetupOnlyInJestConfig(
          repoRoot,
          files,
          hooks.setup,
          config,
        ))
      ) {
        contents = inline;
        inlinedSetup = hooks.setup;
      }
    }
    if (await writeTextIfChanged(vitestGlobalSetupPath, contents)) {
      codemod.add(VITEST_GLOBAL_SETUP_FILE);
      if (inlinedSetup !== null) {
        await removeIfExists(path.join(repoRoot, inlinedSetup));
        codemod.add(inlinedSetup);
        notices.add(
          `Inlined ${inlinedSetup} into vitest.global-setup.mjs and removed it (referenced only by the Jest config).`,
        );
      }
    }
  }
  const importsJestDomEntry = await repoImportsExactPackage(
    repoRoot,
    files,
    "@testing-library/jest-dom",
  );
  const explicitGlobalsPossible =
    testGlobalsExplicitlyCovered &&
    !(await configuredSetupsReferenceTestGlobals(repoRoot, config)) &&
    !packageNeedsAmbientTestGlobals(packageForMocks, importsJestDomEntry) &&
    !hasTestingLibraryTimers &&
    !hasJestFnGlobal;
  if (plan.jestCoexist !== undefined && !explicitGlobalsPossible) {
    throw new Refusal(
      "unsupported-config",
      "coexist mode requires every unit test global to be imported explicitly from Vitest",
    );
  }
  const explicitGlobals =
    plan.jestCoexist !== undefined ? true : explicitGlobalsPossible;
  const coverage = coverageMigration(
    config.raw,
    plan.testCommand,
    repoRoot,
    config.collectCoverageWhen,
  );
  if (!(await pathExists(vitestConfigPath))) {
    const vitestConfig = generateVitestConfig(
      config,
      plan,
      coverage,
      hasImplicitMocks,
      hasTestingLibraryTimers,
      hasJestFnGlobal,
      hasJestGlobals,
      hasGlobalSetup,
      directoryAliases,
      explicitGlobals,
      plannedVitestMajor(repoRoot, plan.minCiNodeMajor),
    );
    if (await writeTextIfChanged(vitestConfigPath, vitestConfig)) {
      codemod.add("vitest.config.mjs");
    }
  }

  const filesRemovedByMigration = new Set<string>();
  if (
    plan.jestCoexist === undefined &&
    config.source === "file" &&
    config.configPath !== null
  ) {
    filesRemovedByMigration.add(config.configPath);
  }
  if (plan.jestCoexist === undefined) {
    for (const relative of plan.jestTransformFiles ?? []) {
      filesRemovedByMigration.add(relative);
    }
  }

  if (packageText !== null) {
    const jestOnlyPackagesToRemove = new Set<string>();
    for (const packageName of plan.jestCoexist === undefined
      ? CONDITIONALLY_REMOVED_JEST_PACKAGES
      : []) {
      if (
        packageJsonHasDependency(packageForMocks, packageName) &&
        !(await packageReferenceRemains(
          repoRoot,
          filesRemovedByMigration,
          packageName,
        ))
      ) {
        jestOnlyPackagesToRemove.add(packageName);
      }
    }
    const keepTypesJestFile = packageJsonHasDependency(
      packageForMocks,
      "@types/jest",
    )
      ? await jestTypesReferenceOutsideMigration(
          repoRoot,
          plan,
          filesRemovedByMigration,
        )
      : null;
    const rewrittenPackage = rewritePackageJson(
      packageText,
      (await planUsesJsdomEnvironmentDocblock(repoRoot, plan))
        ? "jsdom"
        : config.environment,
      plan.testCommand,
      coverage?.provider ?? null,
      jestOnlyPackagesToRemove,
      config.source === "file" ? config.configPath : null,
      "vitest.config.mjs",
      true,
      repoRoot,
      plan.minCiNodeMajor,
      (message) => notices.add(message),
      keepTypesJestFile !== null,
      plan.jestCoexist,
    );
    if (keepTypesJestFile !== null) {
      notices.add(
        `kept @types/jest: ${keepTypesJestFile} imports jest-extended types outside the test files`,
      );
    }
    if (await writeTextIfChanged(packagePath, rewrittenPackage)) {
      codemod.add("package.json");
    }
  }

  for (const relative of plan.editable.config) {
    if (!path.posix.basename(relative).startsWith("tsconfig")) {
      continue;
    }
    if (plan.jestCoexist !== undefined) {
      continue;
    }
    const absolute = path.join(repoRoot, relative);
    const text = await readTextIfExists(absolute);
    if (text === null) {
      continue;
    }
    const rewritten = rewriteTsconfigTypes(
      text,
      (await tsconfigHasTypeRoots(repoRoot, relative)) || explicitGlobals,
    );
    if (rewritten !== null && (await writeTextIfChanged(absolute, rewritten))) {
      codemod.add(relative);
    }
  }

  if (
    plan.jestCoexist === undefined &&
    config.source === "file" &&
    config.configPath !== null
  ) {
    if (await removeIfExists(path.join(repoRoot, config.configPath))) {
      codemod.add(config.configPath);
    }
  }

  if (plan.jestCoexist === undefined) {
    for (const relative of plan.jestTransformFiles ?? []) {
      if (await removeIfExists(path.join(repoRoot, relative))) {
        codemod.add(relative);
      }
    }
  }

  return {
    codemod: [...codemod].sort(),
    pattern: [...pattern].sort(),
    needsRepair: [...needsRepair].sort(),
    notices: [...notices].sort(),
  };
}
