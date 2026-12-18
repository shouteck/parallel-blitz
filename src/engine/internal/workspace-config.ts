import { createRequire } from "node:module";
import path from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";

import picomatch from "picomatch";
import ts from "typescript";

import {
  listFilesRecursive,
  readTextIfExists,
  toPosixPath,
  writeTextIfChanged,
} from "./fs-utils.js";
import { testFilesCallEach } from "./apply/common.js";
import {
  normalizeWorkspacePattern,
  pnpmWorkspacePackagePatterns,
  isRootOnlyWorkspacePattern,
} from "./pnpm-workspace.js";
import { coverageThresholds } from "./coverage-settings.js";
import type { JestConfigInfo } from "./jest-config.js";
import {
  classifyModuleNameMapperEntry,
  isPathAliasValue,
  mapperAliasEntries,
  moduleNameMapperRegexLiteral,
  stripRootDir,
} from "./module-name-mapper.js";
import { resolveCatalogRange } from "./package-catalog.js";
import { translateTestSelection } from "./test-selection.js";

type UnknownRecord = Record<string, unknown>;

export interface WorkspaceDiscoveryOptions {
  readonly filter?: string | readonly string[];
}

export interface WorkspacePackage {
  readonly name: string;
  readonly dir: string;
  readonly absDir: string;
  readonly hasJestConfig: boolean;
  readonly hasVitestConfig: boolean;
  readonly workspaceDeps: readonly string[];
  readonly workspacePackageNames: readonly string[];
  readonly isLeaf: boolean;
  readonly jestConfigPath: string | null;
  readonly vitestConfigPath: string | null;
}

export interface GeneratePackageVitestConfigOptions {
  readonly workspacePackageNames?: readonly string[];
  /**
   * Lowest `vitest` major any workspace package declares, used when neither
   * the package nor the repo root declares one (the repo's convention).
   */
  readonly repoVitestMajor?: number | null;
  /** Whether the config is written for inclusion in a root workspace run. */
  readonly rootWorkspaceRun?: boolean;
}

export interface WorkspaceConfigGenerationOptions {
  readonly filter?: string | readonly string[];
  readonly leafOnly?: boolean;
  readonly force?: boolean;
  readonly outWorkspace?: string;
}

export interface WorkspacePackageConfigPlan {
  readonly pkg: WorkspacePackage;
  readonly configPath: string;
  readonly action: "generated" | "existing";
}

export interface WorkspaceConfigSkippedPackage {
  readonly pkg: WorkspacePackage;
  readonly reason: "no-jest" | "existing-vitest-config" | "not-leaf";
}

export interface WorkspaceConfigFilePlan {
  readonly path: string;
  readonly content: string;
}

export interface WorkspaceConfigGenerationPlan {
  readonly repoRoot: string;
  readonly workspacePath: string | null;
  readonly rootWorkspaceMode: "write" | "kept-root-config";
  readonly packages: readonly WorkspacePackageConfigPlan[];
  readonly skippedPackages: readonly WorkspaceConfigSkippedPackage[];
  readonly files: readonly WorkspaceConfigFilePlan[];
}

const SKIPPED_WORKSPACE_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
]);

const JEST_CONFIG_EXTENSIONS = [
  ".ts",
  ".js",
  ".mjs",
  ".cjs",
  ".cts",
  ".mts",
  ".json",
];
const VITEST_CONFIG_EXTENSIONS = [".mts", ".ts", ".mjs", ".js", ".cts", ".cjs"];
const HERMETIC_EXCLUDE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/__fixtures__/**",
];

function asRecord(value: unknown): UnknownRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as UnknownRecord;
}

function parseJsonRecord(text: string): UnknownRecord | undefined {
  try {
    return asRecord(JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}

async function readPackageJson(absDir: string): Promise<UnknownRecord | null> {
  const text = await readTextIfExists(path.join(absDir, "package.json"));
  if (text === null) return null;
  return parseJsonRecord(text) ?? null;
}

function stringList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function stringMap(value: unknown): Record<string, unknown> {
  const record = asRecord(value);
  if (record === undefined) return {};
  return { ...record };
}

function workspacePatternsFromPackageJson(
  packageJson: UnknownRecord | null,
): string[] {
  if (packageJson === null) return [];
  const workspaces = packageJson.workspaces;
  if (Array.isArray(workspaces)) return stringList(workspaces);
  const record = asRecord(workspaces);
  if (record === undefined) return [];
  return stringList(record.packages);
}

async function workspacePatterns(repoRoot: string): Promise<string[]> {
  const patterns: string[] = [];
  const pnpmWorkspace = await readTextIfExists(
    path.join(repoRoot, "pnpm-workspace.yaml"),
  );
  if (pnpmWorkspace !== null) {
    patterns.push(...pnpmWorkspacePackagePatterns(pnpmWorkspace));
  }
  patterns.push(
    ...workspacePatternsFromPackageJson(await readPackageJson(repoRoot)),
  );
  return [
    ...new Set(
      patterns
        .filter((pattern) => !isRootOnlyWorkspacePattern(pattern))
        .map(normalizeWorkspacePattern)
        .filter((pattern) => pattern.length > 0),
    ),
  ];
}

function globMatcher(pattern: string): (value: string) => boolean {
  return picomatch(pattern, { dot: true });
}

function matchesWorkspacePatterns(
  relativeDir: string,
  patterns: readonly string[],
): boolean {
  const positive = patterns.filter((pattern) => !pattern.startsWith("!"));
  const negative = patterns
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => normalizeWorkspacePattern(pattern.slice(1)));
  return (
    positive.some((pattern) => globMatcher(pattern)(relativeDir)) &&
    !negative.some((pattern) => globMatcher(pattern)(relativeDir))
  );
}

async function collectWorkspaceCandidateDirs(
  repoRoot: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  out.set("", repoRoot);

  async function walk(absDir: string, relativeDir: string): Promise<void> {
    const entries = await readdir(absDir, { withFileTypes: true });
    entries.sort((left, right) => {
      if (left.name < right.name) return -1;
      if (left.name > right.name) return 1;
      return 0;
    });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (SKIPPED_WORKSPACE_DIRECTORIES.has(entry.name)) continue;
      const childRelative =
        relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      const childAbsolute = path.join(absDir, entry.name);
      out.set(childRelative, childAbsolute);
      await walk(childAbsolute, childRelative);
    }
  }

  await walk(repoRoot, "");
  return out;
}

function preferredConfigPath(
  entries: readonly string[],
  stem: "jest.config" | "vitest.config",
  extensions: readonly string[],
): string | null {
  const names = new Set(entries);
  for (const extension of extensions) {
    const candidate = `${stem}${extension}`;
    if (names.has(candidate)) return candidate;
  }
  const prefix = `${stem}.`;
  const additional = entries.filter((entry) => entry.startsWith(prefix)).sort();
  return additional[0] ?? null;
}

function packageJsonHasJestConfig(packageJson: UnknownRecord): boolean {
  return asRecord(packageJson.jest) !== undefined;
}

function packageJsonHasJestTestScript(packageJson: UnknownRecord): boolean {
  const scripts = asRecord(packageJson.scripts);
  const test = scripts?.test;
  if (typeof test !== "string") return false;
  return /(?:^|[\s;&|])(?:npx\s+|pnpm\s+|yarn\s+)?jest(?:\s|$)/u.test(test);
}

interface PackageConfigFiles {
  readonly jestConfigPath: string | null;
  readonly vitestConfigPath: string | null;
}

async function findPackageConfigFiles(
  absDir: string,
  packageJson: UnknownRecord,
): Promise<PackageConfigFiles> {
  let entries: string[] = [];
  try {
    entries = await readdir(absDir);
  } catch {
    entries = [];
  }
  const jestConfigFile = preferredConfigPath(
    entries,
    "jest.config",
    JEST_CONFIG_EXTENSIONS,
  );
  const vitestConfigFile = preferredConfigPath(
    entries,
    "vitest.config",
    VITEST_CONFIG_EXTENSIONS,
  );
  return {
    jestConfigPath:
      jestConfigFile === null
        ? packageJsonHasJestConfig(packageJson)
          ? path.join(absDir, "package.json")
          : null
        : path.join(absDir, jestConfigFile),
    vitestConfigPath:
      vitestConfigFile === null ? null : path.join(absDir, vitestConfigFile),
  };
}

function dependencyNames(
  packageJson: UnknownRecord,
  fields: readonly string[],
): string[] {
  const names = new Set<string>();
  for (const field of fields) {
    const dependencies = asRecord(packageJson[field]);
    if (dependencies === undefined) continue;
    for (const name of Object.keys(dependencies)) names.add(name);
  }
  return [...names].sort();
}

function filterNames(
  packages: readonly WorkspacePackage[],
  filter: string | readonly string[] | undefined,
): WorkspacePackage[] {
  const filters: readonly string[] =
    typeof filter === "string" ? [filter] : (filter ?? []);
  if (filters.length === 0) return [...packages];
  return packages.filter((pkg) =>
    filters.some((pattern) => globMatcher(pattern)(pkg.name)),
  );
}

interface WorkspacePackageSeed {
  readonly name: string;
  readonly dir: string;
  readonly absDir: string;
  readonly hasJestConfig: boolean;
  readonly hasVitestConfig: boolean;
  readonly jestConfigPath: string | null;
  readonly vitestConfigPath: string | null;
  readonly dependencyNames: readonly string[];
}

async function discoverWorkspacePackageSeeds(
  repoRoot: string,
): Promise<WorkspacePackageSeed[]> {
  const root = path.resolve(repoRoot);
  const patterns = await workspacePatterns(root);
  if (patterns.length === 0) return [];
  const candidates = await collectWorkspaceCandidateDirs(root);
  const seeds: WorkspacePackageSeed[] = [];
  const seen = new Set<string>();
  for (const [relativeDir, absDir] of [...candidates.entries()].sort()) {
    if (!matchesWorkspacePatterns(relativeDir, patterns)) continue;
    const packageJson = await readPackageJson(absDir);
    if (packageJson === null || typeof packageJson.name !== "string") continue;
    const canonical = path.resolve(absDir);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    const configs = await findPackageConfigFiles(absDir, packageJson);
    const hasJestConfig =
      configs.jestConfigPath !== null ||
      packageJsonHasJestTestScript(packageJson);
    seeds.push({
      name: packageJson.name,
      dir: relativeDir === "" ? "." : toPosixPath(relativeDir),
      absDir,
      hasJestConfig,
      hasVitestConfig: configs.vitestConfigPath !== null,
      jestConfigPath: configs.jestConfigPath,
      vitestConfigPath: configs.vitestConfigPath,
      dependencyNames: dependencyNames(packageJson, [
        "dependencies",
        "peerDependencies",
      ]),
    });
  }
  seeds.sort((left, right) => left.dir.localeCompare(right.dir));
  return seeds;
}

async function discoverWorkspacePackagesUnfiltered(
  repoRoot: string,
): Promise<WorkspacePackage[]> {
  const seeds = await discoverWorkspacePackageSeeds(repoRoot);
  const workspaceNames = new Set(seeds.map((seed) => seed.name));
  return seeds.map((seed) => {
    const workspaceDeps = seed.dependencyNames.filter((name) =>
      workspaceNames.has(name),
    );
    return {
      name: seed.name,
      dir: seed.dir,
      absDir: seed.absDir,
      hasJestConfig: seed.hasJestConfig,
      hasVitestConfig: seed.hasVitestConfig,
      workspaceDeps,
      workspacePackageNames: seeds.map((row) => row.name),
      isLeaf: workspaceDeps.length === 0,
      jestConfigPath: seed.jestConfigPath,
      vitestConfigPath: seed.vitestConfigPath,
    };
  });
}

export async function discoverWorkspacePackages(
  repoRoot: string,
  options: WorkspaceDiscoveryOptions = {},
): Promise<WorkspacePackage[]> {
  return filterNames(
    await discoverWorkspacePackagesUnfiltered(repoRoot),
    options.filter,
  );
}

function scriptKindFor(filePath: string): ts.ScriptKind {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".js" || extension === ".mjs" || extension === ".cjs") {
    return ts.ScriptKind.JS;
  }
  if (extension === ".jsx") return ts.ScriptKind.JSX;
  if (extension === ".tsx") return ts.ScriptKind.TSX;
  return ts.ScriptKind.TS;
}

type StaticValue =
  { readonly found: true; readonly value: unknown } | { readonly found: false };

function staticFailure(): StaticValue {
  return { found: false };
}

function staticSuccess(value: unknown): StaticValue {
  return { found: true, value };
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  for (;;) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isAsExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isTypeAssertionExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isSatisfiesExpression(current)) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

function staticPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

function staticValue(expression: ts.Expression): StaticValue {
  const node = unwrapExpression(expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return staticSuccess(node.text);
  }
  if (ts.isNumericLiteral(node)) {
    const value = Number(node.text);
    return Number.isFinite(value) ? staticSuccess(value) : staticFailure();
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return staticSuccess(true);
  if (node.kind === ts.SyntaxKind.FalseKeyword) return staticSuccess(false);
  if (node.kind === ts.SyntaxKind.NullKeyword) return staticSuccess(null);
  if (
    ts.isPrefixUnaryExpression(node) &&
    (node.operator === ts.SyntaxKind.MinusToken ||
      node.operator === ts.SyntaxKind.PlusToken)
  ) {
    const operand = staticValue(node.operand);
    if (!operand.found || typeof operand.value !== "number") {
      return staticFailure();
    }
    return staticSuccess(
      node.operator === ts.SyntaxKind.MinusToken
        ? -operand.value
        : operand.value,
    );
  }
  if (ts.isArrayLiteralExpression(node)) {
    const values: unknown[] = [];
    for (const element of node.elements) {
      if (ts.isSpreadElement(element) || ts.isOmittedExpression(element)) {
        return staticFailure();
      }
      const value = staticValue(element);
      if (!value.found) return staticFailure();
      values.push(value.value);
    }
    return staticSuccess(values);
  }
  if (ts.isObjectLiteralExpression(node)) {
    const output: Record<string, unknown> = {};
    for (const property of node.properties) {
      if (
        !ts.isPropertyAssignment(property) ||
        ts.isComputedPropertyName(property.name)
      ) {
        continue;
      }
      const key = staticPropertyName(property.name);
      if (key === undefined) continue;
      const value = staticValue(property.initializer);
      if (value.found) output[key] = value.value;
    }
    return staticSuccess(output);
  }
  return staticFailure();
}

function isModuleExportsAccess(expression: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(expression)) return false;
  if (expression.name.text !== "exports") return false;
  return (
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "module"
  );
}

function isExportsDefaultAccess(expression: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(expression)) return false;
  if (expression.name.text !== "default") return false;
  return (
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "exports"
  );
}

function exportedConfigExpression(
  sourceFile: ts.SourceFile,
): ts.Expression | null {
  const declarations = new Map<string, ts.Expression>();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.initializer !== undefined
      ) {
        declarations.set(declaration.name.text, declaration.initializer);
      }
    }
  }

  let exported: ts.Expression | null = null;
  for (const statement of sourceFile.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      exported = statement.expression;
      break;
    }
    if (!ts.isExpressionStatement(statement)) continue;
    const expression = statement.expression;
    if (!ts.isBinaryExpression(expression)) continue;
    if (expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
    if (
      isModuleExportsAccess(expression.left) ||
      isExportsDefaultAccess(expression.left)
    ) {
      exported = expression.right;
      break;
    }
  }
  if (exported === null) return null;

  let current: ts.Expression = unwrapExpression(exported);
  const seen = new Set<string>();
  while (ts.isIdentifier(current)) {
    if (seen.has(current.text)) return null;
    seen.add(current.text);
    const next = declarations.get(current.text);
    if (next === undefined) return null;
    current = unwrapExpression(next);
  }
  return current;
}

function extractStaticJestConfig(
  source: string,
  filePath: string,
): UnknownRecord {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(filePath),
  );
  const exported = exportedConfigExpression(sourceFile);
  if (exported === null) return {};
  const value = staticValue(exported);
  if (!value.found) return {};
  return asRecord(value.value) ?? {};
}

async function readWorkspaceJestRawConfig(
  pkg: WorkspacePackage,
): Promise<UnknownRecord> {
  if (pkg.jestConfigPath !== null) {
    const text = await readTextIfExists(pkg.jestConfigPath);
    if (text !== null) {
      if (pkg.jestConfigPath.endsWith(`${path.sep}package.json`)) {
        return stringMap(parseJsonRecord(text)?.jest);
      }
      if (pkg.jestConfigPath.endsWith(".json")) {
        return parseJsonRecord(text) ?? {};
      }
      return extractStaticJestConfig(text, pkg.jestConfigPath);
    }
  }
  const packageJson = await readPackageJson(pkg.absDir);
  return stringMap(packageJson?.jest);
}

function dependencyVersion(
  packageJson: UnknownRecord | null,
  name: string,
): string | null {
  if (packageJson === null) return null;
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    const dependencies = asRecord(packageJson[field]);
    const version = dependencies?.[name];
    if (typeof version === "string") return version;
  }
  return null;
}

function installedJestVersion(absDir: string): string | null {
  try {
    const require = createRequire(path.join(absDir, "package.json"));
    const packageJsonPath = require.resolve("jest/package.json");
    const record = parseJsonRecord(readFileSync(packageJsonPath, "utf8"));
    return typeof record?.version === "string" ? record.version : null;
  } catch {
    return null;
  }
}

function jestVersionHint(
  packageJson: UnknownRecord | null,
  absDir: string,
): string | null {
  const declaredRange = dependencyVersion(packageJson, "jest");
  const declared =
    declaredRange === null
      ? null
      : resolveCatalogRange(absDir, "jest", declaredRange);
  if (declared !== null && /(?:^|\D)(29|30)(?:\D|$)/u.test(declared)) {
    return declared;
  }
  return installedJestVersion(absDir) ?? declared;
}

function normalizeEnvironment(value: unknown, packageName: string): string {
  const environment = typeof value === "string" ? value : "node";
  if (environment === "jest-environment-node" || environment === "node") {
    return "node";
  }
  if (environment === "jest-environment-jsdom" || environment === "jsdom") {
    return "jsdom";
  }
  if (
    environment === "happy-dom" ||
    environment === "@happy-dom/jest-environment" ||
    environment === "jest-environment-happy-dom"
  ) {
    return "happy-dom";
  }
  throw new Error(
    `${packageName}: unsupported Jest testEnvironment for workspace config generation: ${environment}`,
  );
}

async function workspaceJestConfigInfo(
  pkg: WorkspacePackage,
): Promise<JestConfigInfo> {
  const raw = await readWorkspaceJestRawConfig(pkg);
  const packageJson = await readPackageJson(pkg.absDir);
  const configIsPackageJson =
    pkg.jestConfigPath !== null &&
    path.basename(pkg.jestConfigPath) === "package.json";
  return {
    source:
      pkg.jestConfigPath === null
        ? "default"
        : configIsPackageJson
          ? "package"
          : "file",
    configPath: pkg.jestConfigPath,
    environment:
      typeof raw.testEnvironment === "string" ? raw.testEnvironment : "node",
    setupFiles: stringList(raw.setupFiles),
    setupFilesAfterEnv: stringList(raw.setupFilesAfterEnv),
    testMatch: stringList(raw.testMatch),
    testRegex: stringList(raw.testRegex),
    testPathIgnorePatterns: stringList(raw.testPathIgnorePatterns),
    modulePathIgnorePatterns: stringList(raw.modulePathIgnorePatterns),
    roots: stringList(raw.roots),
    moduleFileExtensions: stringList(raw.moduleFileExtensions),
    moduleDirectories: stringList(raw.moduleDirectories),
    modulePaths: stringList(raw.modulePaths),
    jestVersion: jestVersionHint(packageJson, pkg.absDir),
    moduleNameMapper: stringMap(raw.moduleNameMapper),
    rootDir: typeof raw.rootDir === "string" ? raw.rootDir : ".",
    usesGlobals: raw.globals !== false,
    collectCoverageWhen: null,
    raw,
    gaps: [],
  };
}

function quote(value: string): string {
  return JSON.stringify(value);
}

function localMapperTarget(value: string): string | null {
  if (!isPathAliasValue(value)) return null;
  if (
    (value.startsWith("/") && !value.startsWith("<rootDir>")) ||
    value.startsWith("../")
  ) {
    return null;
  }
  const stripped = stripRootDir(value);
  const normalized = path.posix.normalize(stripped).replace(/\/+$/u, "");
  if (
    normalized === "" ||
    normalized === "." ||
    normalized.startsWith("../") ||
    normalized === ".." ||
    normalized.split("/").includes("..") ||
    path.posix.isAbsolute(normalized)
  ) {
    return normalized === "." ? "." : null;
  }
  return normalized;
}

function insideDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

interface WorkspaceMapperTarget {
  readonly value?: string;
  readonly reason?: string;
}

function workspaceMapperTarget(
  value: string,
  packageDir: string,
  repoRoot: string,
): WorkspaceMapperTarget {
  if (!isPathAliasValue(value)) {
    return { reason: `target ${quote(value)} is not a repository path` };
  }
  let absolute: string;
  if (value.startsWith("<rootDir>")) {
    absolute = path.resolve(
      packageDir,
      value.slice("<rootDir>".length).replace(/^\/+/, ""),
    );
  } else if (path.isAbsolute(value)) {
    absolute = path.resolve(value);
    if (!insideDirectory(packageDir, absolute)) {
      return {
        reason: `absolute target ${quote(value)} is outside the package root`,
      };
    }
  } else {
    absolute = path.resolve(packageDir, value);
  }
  if (!insideDirectory(repoRoot, absolute)) {
    return {
      reason: `target ${quote(value)} resolves outside the repository root`,
    };
  }
  const relative = path.relative(packageDir, absolute);
  return { value: relative === "" ? "." : toPosixPath(relative) };
}

function plainAliasFind(key: string): string {
  let find = key;
  if (find.startsWith("^")) find = find.slice(1);
  if (find.endsWith("$")) find = find.slice(0, -1);
  return find;
}

function regexTextForPackageMatch(key: string): string {
  return key
    .replaceAll("\\/", "/")
    .replace(/[\\^$]/gu, "")
    .replace(/^\^+/u, "")
    .replace(/\$+$/u, "");
}

function aliasConcernsWorkspacePackage(
  rawKey: string,
  find: string,
  workspacePackageNames: readonly string[],
): boolean {
  const regexText = regexTextForPackageMatch(rawKey);
  return workspacePackageNames.some(
    (name) =>
      find === name ||
      find.startsWith(`${name}/`) ||
      regexText === name ||
      regexText.startsWith(`${name}/`),
  );
}

interface WorkspaceAliasEntry {
  readonly find: string;
  readonly value: string;
  readonly regex: boolean;
  readonly replacementKind: "path" | "module";
}

function workspaceMapperRefusal(
  packageName: string,
  key: string,
  reason: string,
): Error {
  return new Error(
    `${packageName}: moduleNameMapper entry ${quote(key)} cannot be translated for workspace config generation: ${reason}`,
  );
}

function workspaceAliasEntries(
  moduleNameMapper: Readonly<Record<string, unknown>>,
  workspacePackageNames: readonly string[],
  packageName: string,
  packageDir: string,
  repoRoot: string,
): WorkspaceAliasEntry[] {
  for (const [rawKey, rawValue] of Object.entries(moduleNameMapper)) {
    if (
      aliasConcernsWorkspacePackage(
        rawKey,
        plainAliasFind(rawKey),
        workspacePackageNames,
      )
    ) {
      continue;
    }
    if (typeof rawValue !== "string") {
      throw workspaceMapperRefusal(
        packageName,
        rawKey,
        "the mapper value is not a string",
      );
    }
    if (classifyModuleNameMapperEntry(rawKey, rawValue) === "unsupported") {
      throw workspaceMapperRefusal(
        packageName,
        rawKey,
        "the mapper shape is unsupported",
      );
    }
  }

  const entries: WorkspaceAliasEntry[] = [];
  const seen = new Set<string>();
  for (const mapperEntry of mapperAliasEntries(moduleNameMapper)) {
    if (mapperEntry.kind === "regex" && !mapperEntry.newlySupportedRegex) {
      continue;
    }
    if (
      aliasConcernsWorkspacePackage(
        mapperEntry.rawKey,
        mapperEntry.find,
        workspacePackageNames,
      )
    ) {
      continue;
    }

    let value = mapperEntry.value;
    let replacementKind: "path" | "module" = "module";
    const targetIsPath =
      mapperEntry.kind === "path" ||
      (mapperEntry.kind === "regex" && isPathAliasValue(mapperEntry.rawValue));
    if (targetIsPath) {
      const rawTarget =
        mapperEntry.origin === "prefix-capture"
          ? mapperEntry.rawValue.replace(/\/?\$1$/u, "") || "."
          : mapperEntry.rawValue;
      const resolved = workspaceMapperTarget(rawTarget, packageDir, repoRoot);
      if (resolved.value === undefined) {
        throw workspaceMapperRefusal(
          packageName,
          mapperEntry.rawKey,
          resolved.reason ?? "the mapper target is unsupported",
        );
      }
      value = resolved.value;
      replacementKind = "path";
    }

    const regex = mapperEntry.kind === "regex";
    const dedupeKey = `${regex ? "regex" : "plain"}:${replacementKind}:${mapperEntry.find}:${value}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    entries.push({
      find: mapperEntry.find,
      value,
      regex,
      replacementKind,
    });
  }
  return entries;
}

function mapperReplacementExpression(alias: WorkspaceAliasEntry): string {
  return alias.replacementKind === "path"
    ? `path.resolve(import.meta.dirname, ${quote(alias.value)})`
    : quote(alias.value);
}

function pushAliasConfig(
  lines: string[],
  aliases: readonly WorkspaceAliasEntry[],
  rootWorkspaceRun: boolean,
): void {
  if (!rootWorkspaceRun && aliases.length === 0) return;
  lines.push("  resolve: {");
  if (rootWorkspaceRun) lines.push("    preserveSymlinks: false,");
  if (aliases.length > 0) {
    const useArray = aliases.some((alias) => alias.regex);
    if (useArray) {
      lines.push("    alias: [");
      for (const alias of aliases) {
        const find = alias.regex
          ? moduleNameMapperRegexLiteral(alias.find, alias.value)
          : quote(alias.find);
        lines.push(
          `      { find: ${find}, replacement: ${mapperReplacementExpression(alias)} },`,
        );
      }
      lines.push("    ],");
    } else {
      lines.push("    alias: {");
      for (const alias of aliases) {
        lines.push(
          `      ${quote(alias.find)}: ${mapperReplacementExpression(alias)},`,
        );
      }
      lines.push("    },");
    }
  }
  lines.push("  },");
}

function localSetupFile(value: string): string | null {
  if (path.posix.isAbsolute(value) || value.startsWith("../")) return null;
  const normalized = localMapperTarget(value);
  return normalized === null || normalized === "." ? null : normalized;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function ciRequiredCoverageReporters(repoRoot: string): string[] {
  const workflowsDir = path.join(repoRoot, ".github", "workflows");
  const required = new Set<string>();
  try {
    const entries = readdirSync(workflowsDir);
    for (const entry of entries) {
      if (!entry.endsWith(".yml") && !entry.endsWith(".yaml")) continue;
      const text = readFileSync(path.join(workflowsDir, entry), "utf8");
      if (/lcov\.info\b/.test(text)) required.add("lcov");
      if (/coverage-final\.json\b/.test(text)) required.add("json");
      if (/coverage-summary\.json\b/.test(text)) required.add("json-summary");
      if (/clover\.xml\b/.test(text)) required.add("clover");
      if (/cobertura-coverage\.xml\b/.test(text)) required.add("cobertura");
    }
  } catch {
    // No workflows directory.
  }
  return [...required].sort();
}

export interface SanitizedCoveragePlan {
  readonly gated: boolean;
  readonly reporters: readonly string[];
  readonly allFalse: boolean;
}

export function sanitizeWorkspaceCoverage(
  repoRoot: string,
  jestConfigRaw: UnknownRecord,
  pkgManifest: UnknownRecord | null,
): SanitizedCoveragePlan {
  const pkgJest = asRecord(pkgManifest?.jest);
  const hasThreshold =
    asRecord(jestConfigRaw.coverageThreshold) !== undefined ||
    asRecord(pkgJest?.coverageThreshold) !== undefined;
  const ciReporters = ciRequiredCoverageReporters(repoRoot);
  const scripts = asRecord(pkgManifest?.scripts);
  const testScript = typeof scripts?.test === "string" ? scripts.test : "";
  const allFalse =
    testScript.includes("--passWithNoTests") &&
    testScript.includes("--coverage");
  if (ciReporters.length > 0) {
    return { gated: true, reporters: ciReporters, allFalse };
  }
  if (hasThreshold) {
    const rawReporters =
      jestConfigRaw.coverageReporters ?? pkgJest?.coverageReporters;
    const declared = Array.isArray(rawReporters)
      ? rawReporters.filter((r): r is string => typeof r === "string")
      : [];
    const preferred =
      declared.find((r) => r === "lcov" || r === "json-summary") ?? "lcov";
    return { gated: true, reporters: [preferred], allFalse };
  }
  // No coverageThreshold and no CI artifact upload: zero file-based reporters.
  return { gated: false, reporters: ["text-summary"], allFalse };
}

// WorkerPoolConstraint: Jest worker limits a repo already set for its CI
// runners (--maxWorkers or maxWorkers in the Jest config) become
// `test.maxWorkers` in the generated Vitest config. `maxWorkers` is the one
// worker cap Vitest 1, 2, 3 and 4 all honour; `poolOptions` no longer exists
// in Vitest 4.
export interface JestWorkerLimit {
  /** A positive integer, or a percentage string such as "50%". */
  readonly maxWorkers: number | string;
  /** Where the limit was found, e.g. ".github/workflows/ci.yml:42". */
  readonly source: string;
}

const CI_CONFIG_DIRS = [".github/workflows", ".circleci"];
const CI_CONFIG_FILES = [
  ".gitlab-ci.yml",
  ".travis.yml",
  "azure-pipelines.yml",
  "bitbucket-pipelines.yml",
];
// Scripts CI usually runs even when no CI file names them.
const DEFAULT_CI_SCRIPT_NAMES = new Set(["test", "test:ci", "ci"]);

function workerLimitValue(raw: string | undefined): number | string | null {
  const value = (raw ?? "").replace(/^["']|["',]+$/g, "");
  if (/^[1-9]\d*$/.test(value)) return Number(value);
  if (/^[1-9]\d*%$/.test(value)) return value;
  return null;
}

function isJestToken(token: string): boolean {
  return /(^|\/)jest(\.js)?$/.test(token.replace(/^["']|["',]+$/g, ""));
}

/** Jest worker limits on each shell command segment of `text`. */
export function jestWorkerLimitsInText(
  text: string,
  source: string,
): JestWorkerLimit[] {
  const limits: JestWorkerLimit[] = [];
  const lines = text.split(/\r?\n/);
  for (const [lineIndex, line] of lines.entries()) {
    if (line.trimStart().startsWith("#")) continue;
    const at = `${source}:${String(lineIndex + 1)}`;
    for (const segment of line.split(/&&|\|\||;|\|/)) {
      const tokens = segment.trim().split(/\s+/).filter(Boolean);
      // Debug and watch invocations are local-only; they never size CI.
      if (
        tokens.some((token) =>
          /^--(inspect|watch)/.test(token.replace(/^["']/, "")),
        )
      ) {
        continue;
      }
      const jest = tokens.some(isJestToken);
      for (let index = 0; index < tokens.length; index += 1) {
        const token = (tokens[index] ?? "").replace(/^["']|["',]+$/g, "");
        const next = tokens[index + 1];
        let value: number | string | null = null;
        const inline = /^--max(?:Workers|-workers)=(.+)$/.exec(token);
        if (inline !== null) value = workerLimitValue(inline[1]);
        else if (token === "--maxWorkers" || token === "--max-workers") {
          value = workerLimitValue(next);
        } else if (jest && token === "-w") value = workerLimitValue(next);
        if (value !== null) limits.push({ maxWorkers: value, source: at });
      }
    }
  }
  return limits;
}

function readCiConfigTexts(
  repoRoot: string,
): { readonly source: string; readonly text: string }[] {
  const texts: { source: string; text: string }[] = [];
  for (const dir of CI_CONFIG_DIRS) {
    let entries: string[];
    try {
      entries = readdirSync(path.join(repoRoot, dir)).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.endsWith(".yml") && !entry.endsWith(".yaml")) continue;
      try {
        texts.push({
          source: `${dir}/${entry}`,
          text: readFileSync(path.join(repoRoot, dir, entry), "utf8"),
        });
      } catch {
        // Unreadable entry (e.g. a directory named *.yml).
      }
    }
  }
  for (const file of CI_CONFIG_FILES) {
    try {
      texts.push({
        source: file,
        text: readFileSync(path.join(repoRoot, file), "utf8"),
      });
    } catch {
      // Not present.
    }
  }
  return texts;
}

function ciScriptLimits(
  manifest: UnknownRecord | null,
  manifestLabel: string,
  ciText: string,
): JestWorkerLimit[] {
  const scripts = asRecord(manifest?.scripts);
  if (scripts === undefined) return [];
  const limits: JestWorkerLimit[] = [];
  for (const name of Object.keys(scripts).sort()) {
    const body = scripts[name];
    if (typeof body !== "string") continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const namedByCi = new RegExp(`(^|[\\s"'])${escaped}($|[\\s"'])`, "m").test(
      ciText,
    );
    if (!namedByCi && !DEFAULT_CI_SCRIPT_NAMES.has(name)) continue;
    limits.push(
      ...jestWorkerLimitsInText(body, `${manifestLabel}#scripts.${name}`).map(
        (limit) => ({ ...limit, source: limit.source.replace(/:1$/, "") }),
      ),
    );
  }
  return limits;
}

/**
 * The tightest Jest worker limit the repo sets for CI, or null when none is
 * set. Integer limits win over percentages because they bound memory on any
 * runner size; among integers the smallest wins.
 */
export function ciJestWorkerLimit(
  repoRoot: string,
  packageDir: string,
  jestConfigRaw: UnknownRecord,
  pkgManifest: UnknownRecord | null,
): JestWorkerLimit | null {
  const ciTexts = readCiConfigTexts(repoRoot);
  const ciText = ciTexts.map((entry) => entry.text).join("\n");
  const limits: JestWorkerLimit[] = [];
  for (const entry of ciTexts) {
    limits.push(...jestWorkerLimitsInText(entry.text, entry.source));
  }
  const packageLabel =
    path.relative(repoRoot, path.join(packageDir, "package.json")) ||
    "package.json";
  limits.push(
    ...ciScriptLimits(pkgManifest, toPosixPath(packageLabel), ciText),
  );
  if (path.resolve(packageDir) !== path.resolve(repoRoot)) {
    let rootManifest: UnknownRecord | null = null;
    try {
      rootManifest =
        parseJsonRecord(
          readFileSync(path.join(repoRoot, "package.json"), "utf8"),
        ) ?? null;
    } catch {
      rootManifest = null;
    }
    limits.push(...ciScriptLimits(rootManifest, "package.json", ciText));
  }
  const configured = workerLimitValue(
    typeof jestConfigRaw.maxWorkers === "number"
      ? String(jestConfigRaw.maxWorkers)
      : typeof jestConfigRaw.maxWorkers === "string"
        ? jestConfigRaw.maxWorkers
        : undefined,
  );
  if (configured !== null) {
    limits.push({ maxWorkers: configured, source: "Jest config maxWorkers" });
  }
  const integers = limits.filter(
    (limit): limit is JestWorkerLimit & { maxWorkers: number } =>
      typeof limit.maxWorkers === "number",
  );
  if (integers.length > 0) {
    return integers.reduce((best, limit) =>
      limit.maxWorkers < best.maxWorkers ? limit : best,
    );
  }
  const percents = limits.filter(
    (limit) => typeof limit.maxWorkers === "string",
  );
  if (percents.length === 0) return null;
  return percents.reduce((best, limit) =>
    Number.parseInt(String(limit.maxWorkers), 10) <
    Number.parseInt(String(best.maxWorkers), 10)
      ? limit
      : best,
  );
}

/**
 * Major version of the `vitest` the package (or, failing that, the repo root)
 * declares, or null when neither declares one (the engine then installs its
 * own Vitest 4).
 */
export function declaredVitestMajor(
  manifests: readonly (UnknownRecord | null)[],
  repoRoot?: string,
): number | null {
  for (const manifest of manifests) {
    for (const field of ["devDependencies", "dependencies"]) {
      const range = asRecord(manifest?.[field])?.vitest;
      if (typeof range !== "string") continue;
      const resolved =
        repoRoot === undefined
          ? range
          : resolveCatalogRange(repoRoot, "vitest", range);
      const match = /(\d+)/.exec(resolved.replace(/^npm:vitest@/, ""));
      if (match !== null) return Number(match[1]);
    }
  }
  return null;
}

function pushWorkerPoolConstraint(
  lines: string[],
  limit: JestWorkerLimit | null,
  vitestMajor: number | null,
): void {
  if (limit === null) {
    lines.push(
      "    // Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.",
    );
    return;
  }
  const value =
    typeof limit.maxWorkers === "number"
      ? String(limit.maxWorkers)
      : quote(limit.maxWorkers);
  lines.push(
    `    // Keeps the Jest worker limit your CI already sets (${limit.source}).`,
  );
  // Vitest 1 and 2 derive minWorkers from the CPU count and crash ("minThreads
  // and maxThreads must not conflict") when maxWorkers is set below it, so
  // they get an explicit matching minWorkers. Vitest 4 removed minWorkers (a
  // type error there) and Vitest 3 doesn't need it.
  if (vitestMajor !== null && vitestMajor <= 2) {
    lines.push(
      `    minWorkers: ${typeof limit.maxWorkers === "number" ? value : "1"},`,
    );
  }
  lines.push(`    maxWorkers: ${value},`);
}

function uniqueOrdered(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function workspacePackageRepoRoot(pkg: WorkspacePackage): string {
  if (pkg.dir === "" || pkg.dir === ".") return path.resolve(pkg.absDir);
  return path.resolve(pkg.absDir, ...pkg.dir.split("/").map(() => ".."));
}

export async function generatePackageVitestConfig(
  pkg: WorkspacePackage,
  options: GeneratePackageVitestConfigOptions = {},
): Promise<string> {
  const jestConfig = await workspaceJestConfigInfo(pkg);
  const selection = translateTestSelection(jestConfig);
  const workspacePackageNames = [
    ...new Set([
      ...(options.workspacePackageNames ?? []),
      ...pkg.workspacePackageNames,
      ...pkg.workspaceDeps,
    ]),
  ];
  const aliases = workspaceAliasEntries(
    jestConfig.moduleNameMapper,
    workspacePackageNames,
    pkg.name,
    pkg.absDir,
    workspacePackageRepoRoot(pkg),
  );
  const setupFiles = uniqueOrdered(
    [...jestConfig.setupFiles, ...jestConfig.setupFilesAfterEnv]
      .map(localSetupFile)
      .filter((value): value is string => value !== null),
  );
  const include = [...new Set(selection.include)];
  const extraExclude = uniqueSorted(selection.exclude).filter(
    (pattern) => !HERMETIC_EXCLUDE.includes(pattern),
  );
  const exclude = [...HERMETIC_EXCLUDE, ...extraExclude];

  const rootWorkspaceRun = options.rootWorkspaceRun !== false;
  const lines: string[] = [];
  if (
    rootWorkspaceRun ||
    aliases.some((alias) => alias.replacementKind === "path")
  ) {
    lines.push('import path from "node:path";');
  }
  lines.push('import { defineConfig } from "vitest/config";');
  lines.push("");
  lines.push("export default defineConfig({");
  if (rootWorkspaceRun) {
    lines.push("  root: import.meta.dirname,");
    lines.push(
      '  cacheDir: path.join(import.meta.dirname, "node_modules/.vite"),',
    );
  }
  pushAliasConfig(lines, aliases, rootWorkspaceRun);
  lines.push("  test: {");
  lines.push(
    `    environment: ${quote(normalizeEnvironment(jestConfig.environment, pkg.name))},`,
  );
  lines.push("    include: [");
  for (const pattern of include) {
    lines.push(`      ${quote(pattern)},`);
  }
  lines.push("    ],");
  lines.push("    exclude: [");
  for (const pattern of exclude) {
    lines.push(`      ${quote(pattern)},`);
  }
  lines.push("    ],");
  if (setupFiles.length > 0) {
    lines.push("    setupFiles: [");
    for (const setupFile of setupFiles) {
      lines.push(`      ${quote(setupFile)},`);
    }
    lines.push("    ],");
  }
  const pkgManifest = await readPackageJson(pkg.absDir);
  const repoRoot = path.resolve(
    pkg.absDir,
    ...pkg.dir.split("/").map(() => ".."),
  );
  const ciRoot = pkg.dir === "." || pkg.dir === "" ? pkg.absDir : repoRoot;
  let rootManifest: UnknownRecord | null = null;
  try {
    rootManifest =
      parseJsonRecord(
        readFileSync(path.join(ciRoot, "package.json"), "utf8"),
      ) ?? null;
  } catch {
    rootManifest = null;
  }
  const vitestMajor =
    declaredVitestMajor([pkgManifest, rootManifest], ciRoot) ??
    options.repoVitestMajor ??
    null;
  if (jestConfig.raw.clearMocks === true) {
    lines.push("    clearMocks: true,");
  } else if (vitestMajor !== null && vitestMajor >= 5) {
    // Vitest 5 clears mocks before every test by default; Jest does not.
    lines.push("    clearMocks: false,");
  }
  if (
    vitestMajor !== null &&
    vitestMajor >= 5 &&
    (await testFilesCallEach(
      pkg.absDir,
      (await listFilesRecursive(pkg.absDir)).filter(
        (file) =>
          include.some((pattern) => globMatcher(pattern)(file)) &&
          !exclude.some((pattern) => globMatcher(pattern)(file)),
      ),
    ))
  ) {
    // Jest interpolates .each title values in full; Vitest 5 cuts them at 40.
    lines.push("    taskTitleValueFormatTruncate: 0,");
  }
  pushWorkerPoolConstraint(
    lines,
    ciJestWorkerLimit(ciRoot, pkg.absDir, jestConfig.raw, pkgManifest),
    vitestMajor,
  );
  const sanitizedCoverage = sanitizeWorkspaceCoverage(
    ciRoot,
    jestConfig.raw,
    pkgManifest,
  );
  const scripts = asRecord(pkgManifest?.scripts);
  const allScriptsText = Object.values(scripts ?? {})
    .filter((value): value is string => typeof value === "string")
    .join("\n");
  const usesCoverage =
    sanitizedCoverage.gated ||
    sanitizedCoverage.allFalse ||
    jestConfig.raw.collectCoverage === true ||
    allScriptsText.includes("--coverage");
  const thresholds = coverageThresholds(jestConfig.raw.coverageThreshold);
  if (usesCoverage) {
    lines.push("    coverage: {");
    if (sanitizedCoverage.allFalse) {
      lines.push("      all: false,");
    }
    lines.push(
      `      reporter: [${sanitizedCoverage.reporters.map(quote).join(", ")}],`,
    );
    if (thresholds !== null) {
      lines.push("      thresholds: {");
      for (const [key, value] of Object.entries(thresholds.global ?? {})) {
        lines.push(`        ${key}: ${String(value)},`);
      }
      for (const [file, metrics] of Object.entries(thresholds.files)) {
        const body = Object.entries(metrics)
          .map(([key, value]) => `${key}: ${String(value)}`)
          .join(", ");
        lines.push(`        ${quote(file)}: { ${body} },`);
      }
      lines.push("      },");
    }
    lines.push("    },");
  }
  lines.push("  },");
  lines.push("});");
  lines.push("");
  return lines.join("\n");
}

function displayWorkspaceConfigPath(
  repoRoot: string,
  configPath: string,
): string {
  const absolute = path.isAbsolute(configPath)
    ? path.resolve(configPath)
    : path.resolve(repoRoot, configPath);
  const relative = path.relative(repoRoot, absolute);
  if (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  ) {
    return toPosixPath(relative);
  }
  return toPosixPath(absolute);
}

export function generateRootVitestWorkspace(
  repoRoot: string,
  configPaths: readonly string[],
): string {
  const root = path.resolve(repoRoot);
  const paths = [
    ...new Set(
      configPaths.map((configPath) =>
        displayWorkspaceConfigPath(root, configPath),
      ),
    ),
  ].sort();
  const lines = ["export default ["];
  for (const configPath of paths) {
    lines.push(`  ${quote(configPath)},`);
  }
  lines.push("];");
  lines.push("");
  return lines.join("\n");
}

const ROOT_VITEST_CONFIG_PATTERN = /^(?:vite|vitest)\.config\.[cm]?[jt]s$/u;
const ROOT_VITEST_WORKSPACE_PATTERN = /^vitest\.workspace\.[cm]?[jt]s$/u;

function sourceHasTestBlock(source: string, file: string): boolean {
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.ESNext,
    true,
    file.endsWith(".ts") || file.endsWith(".mts") || file.endsWith(".cts")
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS,
  );
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      (ts.isPropertyAssignment(node) &&
        ((ts.isIdentifier(node.name) && node.name.text === "test") ||
          (ts.isStringLiteral(node.name) && node.name.text === "test"))) ||
      (ts.isShorthandPropertyAssignment(node) && node.name.text === "test")
    ) {
      found = true;
      return;
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

async function repoKeepsOwnRootVitestConfig(
  repoRoot: string,
  workspacePath: string,
  generatedWorkspace: string,
): Promise<boolean> {
  let entries: string[] = [];
  try {
    entries = await readdir(repoRoot);
  } catch {
    return false;
  }
  for (const entry of entries.sort()) {
    const absolute = path.join(repoRoot, entry);
    if (ROOT_VITEST_WORKSPACE_PATTERN.test(entry)) {
      if (absolute === workspacePath) {
        const existing = await readTextIfExists(absolute);
        if (existing === generatedWorkspace) continue;
      }
      return true;
    }
    if (!ROOT_VITEST_CONFIG_PATTERN.test(entry)) continue;
    const source = await readTextIfExists(absolute);
    if (source !== null && sourceHasTestBlock(source, entry)) return true;
  }
  return false;
}

export async function planWorkspaceConfigGeneration(
  repoRoot: string,
  options: WorkspaceConfigGenerationOptions = {},
): Promise<WorkspaceConfigGenerationPlan> {
  const root = path.resolve(repoRoot);
  const allPackages = await discoverWorkspacePackagesUnfiltered(root);
  const matchingPackages = filterNames(allPackages, options.filter);
  const workspacePackageNames = allPackages.map((pkg) => pkg.name);
  const declaredMajors: number[] = [];
  for (const pkg of allPackages) {
    const major = declaredVitestMajor(
      [await readPackageJson(pkg.absDir)],
      pkg.absDir,
    );
    if (major !== null) declaredMajors.push(major);
  }
  const repoVitestMajor =
    declaredMajors.length === 0 ? null : Math.min(...declaredMajors);
  const packagePlans: WorkspacePackageConfigPlan[] = [];
  const skippedPackages: WorkspaceConfigSkippedPackage[] = [];
  const files: WorkspaceConfigFilePlan[] = [];
  const generatedPackages: {
    readonly pkg: WorkspacePackage;
    readonly configPath: string;
  }[] = [];

  for (const pkg of matchingPackages) {
    if (options.leafOnly === true && !pkg.isLeaf) {
      skippedPackages.push({ pkg, reason: "not-leaf" });
      continue;
    }
    if (!pkg.hasJestConfig) {
      if (pkg.hasVitestConfig && pkg.vitestConfigPath !== null) {
        packagePlans.push({
          pkg,
          configPath: pkg.vitestConfigPath,
          action: "existing",
        });
      } else {
        skippedPackages.push({ pkg, reason: "no-jest" });
      }
      continue;
    }
    if (pkg.hasVitestConfig && options.force !== true) {
      if (pkg.vitestConfigPath !== null) {
        packagePlans.push({
          pkg,
          configPath: pkg.vitestConfigPath,
          action: "existing",
        });
      }
      skippedPackages.push({ pkg, reason: "existing-vitest-config" });
      continue;
    }
    const configPath = path.join(pkg.absDir, "vitest.config.ts");
    packagePlans.push({ pkg, configPath, action: "generated" });
    generatedPackages.push({ pkg, configPath });
  }

  const configPaths = [
    ...new Set(packagePlans.map((plan) => plan.configPath)),
  ].sort();
  const workspacePath =
    options.outWorkspace === undefined
      ? path.join(root, "vitest.workspace.ts")
      : path.isAbsolute(options.outWorkspace)
        ? path.resolve(options.outWorkspace)
        : path.resolve(root, options.outWorkspace);
  const workspaceContent = generateRootVitestWorkspace(root, configPaths);
  const keepRootConfig = await repoKeepsOwnRootVitestConfig(
    root,
    workspacePath,
    workspaceContent,
  );
  for (const generated of generatedPackages) {
    const content = await generatePackageVitestConfig(generated.pkg, {
      workspacePackageNames,
      repoVitestMajor,
      rootWorkspaceRun: !keepRootConfig,
    });
    files.push({ path: generated.configPath, content });
  }
  if (!keepRootConfig) {
    files.push({
      path: workspacePath,
      content: workspaceContent,
    });
  }
  files.sort((left, right) => {
    if (!keepRootConfig) {
      if (left.path === workspacePath) return 1;
      if (right.path === workspacePath) return -1;
    }
    return left.path.localeCompare(right.path);
  });
  return {
    repoRoot: root,
    workspacePath: keepRootConfig ? null : workspacePath,
    rootWorkspaceMode: keepRootConfig ? "kept-root-config" : "write",
    packages: packagePlans,
    skippedPackages,
    files,
  };
}

export async function writeWorkspaceConfigGenerationPlan(
  plan: WorkspaceConfigGenerationPlan,
): Promise<{
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
}> {
  const changed: string[] = [];
  const unchanged: string[] = [];
  for (const file of plan.files) {
    if (await writeTextIfChanged(file.path, file.content))
      changed.push(file.path);
    else unchanged.push(file.path);
  }
  return { changed, unchanged };
}
