import path from "node:path";
import { parseConfigFileTextToJson } from "typescript";
import { normalizeRelativePath, readTextIfExists } from "../fs-utils.js";
import type { JestConfigInfo } from "../jest-config.js";
import {
  moduleReferenceSpecifiers,
  resolveRelativeImport,
} from "../test-import-guard.js";
import { matchesGlob } from "../glob.js";
import { isRecord, j, resolveConfiguredFile, stringList } from "./common.js";

const TEST_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

const TEST_DIRECTORY_PATTERN = /(^|\/)(?:__tests__|tests?)(?:\/|$)/;

const MOCKS_DIRECTORY_PATTERN = /(^|\/)__mocks__(?:\/|$)/;

const SETUP_FILE_BASENAME_PATTERN =
  /^(?:setup(?:[.-][^/]*)?|[^/]+\.setup)\.[cm]?[jt]sx?$/i;

function isTestDirectoryFile(relativePath: string): boolean {
  return TEST_DIRECTORY_PATTERN.test(normalizeRelativePath(relativePath));
}

function relativeImportSpecifiers(source: string): string[] {
  try {
    const root = j(source);
    const specifiers: string[] = [];
    const addSpecifier = (value: unknown) => {
      if (
        typeof value === "string" &&
        (value.startsWith("./") || value.startsWith("../"))
      ) {
        specifiers.push(value);
      }
    };
    root.find(j.ImportDeclaration).forEach((path) => {
      addSpecifier(path.node.source.value);
    });
    root.find(j.ExportNamedDeclaration).forEach((path) => {
      addSpecifier(path.node.source?.value);
    });
    root.find(j.ExportAllDeclaration).forEach((path) => {
      addSpecifier(path.node.source.value);
    });
    return specifiers;
  } catch {
    return [];
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-confusing-void-expression -- jscodeshift and TypeScript AST nodes are untyped here */
function bindingPatternHasName(pattern: any, name: string): boolean {
  if (pattern?.type === "Identifier") return pattern.name === name;
  if (
    pattern?.type === "RestElement" ||
    pattern?.type === "AssignmentPattern"
  ) {
    return bindingPatternHasName(pattern.argument ?? pattern.left, name);
  }
  if (pattern?.type === "ObjectPattern") {
    return (pattern.properties ?? []).some((property: any) =>
      bindingPatternHasName(property.value ?? property.argument, name),
    );
  }
  if (pattern?.type === "ArrayPattern") {
    return (pattern.elements ?? []).some((element: any) =>
      bindingPatternHasName(element, name),
    );
  }
  return false;
}

function declaresJest(root: any): boolean {
  let declared = false;
  const mark = (value: any) => {
    if (bindingPatternHasName(value, "jest")) declared = true;
  };
  root.find(j.ImportDeclaration).forEach((path: any) => {
    if (
      (path.node.specifiers ?? []).some(
        (specifier: any) => specifier.local?.name === "jest",
      )
    ) {
      declared = true;
    }
  });
  root.find(j.VariableDeclarator).forEach((path: any) => mark(path.node.id));
  root.find(j.Function).forEach((path: any) => {
    mark(path.node.id);
    for (const parameter of path.node.params ?? []) mark(parameter);
  });
  root.find(j.ClassDeclaration).forEach((path: any) => mark(path.node.id));
  root.find(j.CatchClause).forEach((path: any) => mark(path.node.param));
  root.find(j.TSInterfaceDeclaration).forEach((path: any) => {
    mark(path.node.id);
  });
  root.find(j.TSTypeAliasDeclaration).forEach((path: any) => {
    mark(path.node.id);
  });
  root.find(j.TSEnumDeclaration).forEach((path: any) => {
    mark(path.node.id);
  });
  return declared;
}

function usesGlobalJest(source: string): boolean {
  try {
    const root = j(source);
    if (declaresJest(root)) return false;
    const memberUse = root.find(j.MemberExpression).some((path: any) => {
      return (
        path.node.object?.type === "Identifier" &&
        path.node.object.name === "jest" &&
        path.node.computed !== true
      );
    });
    if (memberUse) return true;
    return root.find(j.TSQualifiedName).some((path: any) => {
      return (
        path.node.left?.type === "Identifier" && path.node.left.name === "jest"
      );
    });
  } catch {
    return false;
  }
}

function importsJestGlobals(source: string): boolean {
  try {
    const root = j(source);
    if (
      root
        .find(j.ImportDeclaration)
        .some((path) => path.node.source.value === "@jest/globals")
    ) {
      return true;
    }
    return root.find(j.CallExpression).some((path) => {
      const argument = path.node.arguments[0] as
        { type?: string; value?: unknown } | undefined;
      return (
        path.node.callee.type === "Identifier" &&
        path.node.callee.name === "require" &&
        (argument?.type === "Literal" || argument?.type === "StringLiteral") &&
        argument.value === "@jest/globals"
      );
    });
  } catch {
    return false;
  }
}

/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-confusing-void-expression */

function isSetupSourceFile(relativePath: string): boolean {
  return (
    TEST_EXTENSIONS.has(path.posix.extname(relativePath)) &&
    !relativePath.endsWith(".d.ts")
  );
}

interface BuildTsconfigShape {
  readonly exclude: readonly string[];
  readonly include: readonly string[];
  readonly files: readonly string[];
  readonly hasIncludeOrFiles: boolean;
}

function buildTsconfigPath(
  packageJson: Record<string, unknown>,
  fileSet: ReadonlySet<string>,
): string | null {
  const scripts = isRecord(packageJson.scripts) ? packageJson.scripts : {};
  const build = typeof scripts.build === "string" ? scripts.build : "";
  const match =
    /\btsc\b[^&|;]*?\s(?:-p|--project)(?:\s+|=)("[^"]+"|'[^']+'|\S+)/.exec(
      build,
    );
  if (match !== null) {
    const raw = (match[1] ?? "").replace(/^['"]|['"]$/g, "");
    const normalized = normalizeRelativePath(raw.replace(/^\.\//, ""));
    if (!normalized.startsWith("../") && fileSet.has(normalized)) {
      return normalized;
    }
  }
  return fileSet.has("tsconfig.build.json") ? "tsconfig.build.json" : null;
}

async function readBuildTsconfig(
  repoRoot: string,
  fileSet: ReadonlySet<string>,
  packageJson: Record<string, unknown>,
): Promise<BuildTsconfigShape | null> {
  const configPath = buildTsconfigPath(packageJson, fileSet);
  if (configPath === null) return null;
  const text = await readTextIfExists(path.join(repoRoot, configPath));
  if (text === null) return null;
  const parsed = parseConfigFileTextToJson(configPath, text);
  if (!isRecord(parsed.config)) return null;
  return {
    exclude: stringList(parsed.config.exclude),
    include: stringList(parsed.config.include),
    files: stringList(parsed.config.files),
    hasIncludeOrFiles:
      Array.isArray(parsed.config.include) ||
      Array.isArray(parsed.config.files),
  };
}

function configGlobMatches(relativePath: string, glob: string): boolean {
  try {
    return matchesGlob(relativePath, glob);
  } catch {
    return false;
  }
}

function buildConfigExcludesHelper(
  config: BuildTsconfigShape | null,
  helper: string,
): boolean {
  if (config === null) return false;
  if (config.exclude.some((glob) => configGlobMatches(helper, glob))) {
    return true;
  }
  const included = [...config.files, ...config.include];
  return (
    config.hasIncludeOrFiles &&
    !included.some((glob) => configGlobMatches(helper, glob))
  );
}

async function hasOnlyTestOrSetupImporters(
  repoRoot: string,
  fileSet: ReadonlySet<string>,
  testSet: ReadonlySet<string>,
  helper: string,
  isExempt: (file: string) => boolean,
  specifierCache: Map<string, string[]>,
): Promise<boolean> {
  for (const file of [...fileSet].sort()) {
    if (!isSetupSourceFile(file)) continue;
    let specifiers = specifierCache.get(file);
    if (specifiers === undefined) {
      const source = await readTextIfExists(path.join(repoRoot, file));
      specifiers = source === null ? [] : moduleReferenceSpecifiers(source);
      specifierCache.set(file, specifiers);
    }
    const references = specifiers.some(
      (specifier) => resolveRelativeImport(file, specifier, fileSet) === helper,
    );
    if (references && !testSet.has(file) && !isExempt(file)) {
      return false;
    }
  }
  return true;
}

export async function discoverTestDirectorySetup(
  repoRoot: string,
  fileSet: ReadonlySet<string>,
  tests: readonly string[],
  packageJson: Record<string, unknown>,
  setup: ReadonlySet<string>,
  seeds: readonly string[] = [],
): Promise<string[]> {
  const testSet = new Set(tests);
  const discovered = new Set<string>();
  const scanned = new Set<string>();
  const specifierCache = new Map<string, string[]>();
  const buildConfig = await readBuildTsconfig(repoRoot, fileSet, packageJson);
  const queue = [...tests, ...seeds];
  for (const file of fileSet) {
    if (
      !testSet.has(file) &&
      isSetupSourceFile(file) &&
      ((isTestDirectoryFile(file) &&
        SETUP_FILE_BASENAME_PATTERN.test(path.posix.basename(file))) ||
        MOCKS_DIRECTORY_PATTERN.test(normalizeRelativePath(file)))
    ) {
      discovered.add(file);
      queue.push(file);
    }
  }
  const referencesOnlyTests = async (helper: string): Promise<boolean> =>
    hasOnlyTestOrSetupImporters(
      repoRoot,
      fileSet,
      testSet,
      helper,
      (file) => discovered.has(file) || setup.has(file),
      specifierCache,
    );
  while (queue.length > 0) {
    const current = queue.shift() ?? "";
    if (scanned.has(current)) {
      continue;
    }
    scanned.add(current);
    const source = await readTextIfExists(path.join(repoRoot, current));
    if (source === null) {
      continue;
    }
    for (const specifier of relativeImportSpecifiers(source)) {
      const resolved = resolveRelativeImport(current, specifier, fileSet);
      if (
        resolved === null ||
        testSet.has(resolved) ||
        !isSetupSourceFile(resolved)
      ) {
        continue;
      }
      if (!isTestDirectoryFile(resolved)) {
        const resolvedSource = await readTextIfExists(
          path.join(repoRoot, resolved),
        );
        if (resolvedSource === null) {
          continue;
        }
        if (!importsJestGlobals(resolvedSource)) {
          const qualifies =
            usesGlobalJest(resolvedSource) &&
            buildConfigExcludesHelper(buildConfig, resolved) &&
            (await referencesOnlyTests(resolved));
          if (!qualifies) {
            continue;
          }
        }
      }
      if (!discovered.has(resolved)) {
        discovered.add(resolved);
        queue.push(resolved);
      }
    }
  }
  return [...discovered].sort();
}

function resolveConfiguredRepoFile(
  repoRoot: string,
  rootDir: string,
  configured: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const resolved = resolveConfiguredFile(repoRoot, rootDir, configured);
  if (resolved === null || resolved.split("/").includes("node_modules")) {
    return null;
  }
  if (fileSet.has(resolved)) {
    return resolved;
  }
  return resolveRelativeImport("package.json", `./${resolved}`, fileSet);
}

export async function discoverModuleNameMapperMocks(
  repoRoot: string,
  fileSet: ReadonlySet<string>,
  config: JestConfigInfo,
  tests: readonly string[],
  setup: ReadonlySet<string>,
): Promise<string[]> {
  const testSet = new Set(tests);
  const candidates = new Set<string>();
  for (const value of Object.values(config.moduleNameMapper)) {
    if (typeof value !== "string" || value.includes("$")) {
      continue;
    }
    const resolved = resolveConfiguredRepoFile(
      repoRoot,
      config.rootDir,
      value,
      fileSet,
    );
    if (
      resolved === null ||
      !fileSet.has(resolved) ||
      !isSetupSourceFile(resolved) ||
      testSet.has(resolved) ||
      setup.has(resolved)
    ) {
      continue;
    }
    const source = await readTextIfExists(path.join(repoRoot, resolved));
    if (
      source !== null &&
      (importsJestGlobals(source) || usesGlobalJest(source))
    ) {
      candidates.add(resolved);
    }
  }

  const accepted = new Set(candidates);
  const specifierCache = new Map<string, string[]>();
  for (;;) {
    const blocked: string[] = [];
    for (const candidate of accepted) {
      const onlyTestOrSetupImporters = await hasOnlyTestOrSetupImporters(
        repoRoot,
        fileSet,
        testSet,
        candidate,
        (file) => setup.has(file) || accepted.has(file),
        specifierCache,
      );
      if (!onlyTestOrSetupImporters) {
        blocked.push(candidate);
      }
    }
    if (blocked.length === 0) {
      return [...accepted].sort();
    }
    for (const candidate of blocked) {
      accepted.delete(candidate);
    }
  }
}

const JEST_TRANSFORM_FILE_EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".ts"]);

const JEST_TRANSFORM_REFERENCE_LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

function jestTransformConfiguredPath(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return null;
}

function shouldScanJestTransformReference(
  file: string,
  candidate: string,
  configPath: string | null,
): boolean {
  if (file === candidate || file === configPath) {
    return false;
  }
  const segments = file.split("/");
  if (segments.includes("node_modules") || segments.includes(".git")) {
    return false;
  }
  if (JEST_TRANSFORM_REFERENCE_LOCKFILES.has(path.posix.basename(file))) {
    return false;
  }
  return ![".md", ".mdx"].includes(path.posix.extname(file));
}

async function jestTransformFileIsReferenced(
  repoRoot: string,
  files: readonly string[],
  candidate: string,
  configPath: string | null,
): Promise<boolean> {
  const stem = path.posix.basename(candidate, path.posix.extname(candidate));
  for (const file of files) {
    if (!shouldScanJestTransformReference(file, candidate, configPath)) {
      continue;
    }
    const text = await readTextIfExists(path.join(repoRoot, file));
    if (text?.includes(stem) === true) {
      return true;
    }
  }
  return false;
}

export async function discoverJestTransformFiles(
  repoRoot: string,
  files: readonly string[],
  fileSet: ReadonlySet<string>,
  config: JestConfigInfo,
  tests: readonly string[],
  setup: ReadonlySet<string>,
): Promise<string[]> {
  const transform = config.raw.transform;
  if (
    typeof transform !== "object" ||
    transform === null ||
    Array.isArray(transform)
  ) {
    return [];
  }
  const candidates = new Set<string>();
  for (const value of Object.values(transform)) {
    const configured = jestTransformConfiguredPath(value);
    if (
      configured === null ||
      !["<rootDir>/", "./", "../"].some((prefix) =>
        configured.startsWith(prefix),
      )
    ) {
      continue;
    }
    const resolved = resolveConfiguredFile(
      repoRoot,
      config.rootDir,
      configured,
    );
    if (
      resolved === null ||
      !fileSet.has(resolved) ||
      !JEST_TRANSFORM_FILE_EXTENSIONS.has(path.posix.extname(resolved)) ||
      tests.includes(resolved) ||
      setup.has(resolved) ||
      resolved === config.configPath ||
      (await jestTransformFileIsReferenced(
        repoRoot,
        files,
        resolved,
        config.configPath,
      ))
    ) {
      continue;
    }
    candidates.add(resolved);
  }
  return [...candidates].sort();
}
