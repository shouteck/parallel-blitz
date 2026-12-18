import {
  existsSync,
  readdirSync,
  realpathSync,
  readFileSync,
  statSync,
} from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";

export type Gate0SpecifierKind = "import" | "require" | "mock";

export interface Gate0ModuleSpecifier {
  readonly importerFile: string;
  readonly specifier: string;
  readonly kind: Gate0SpecifierKind;
}

export type Gate0DivergenceKind =
  | "source-vs-dist"
  | "cjs-vs-esm-format"
  | "version-mismatch"
  | "mock-target-mismatch"
  | "unresolved-in-vitest"
  | "unresolved-in-jest"
  | "path-mismatch"
  | "coverage-reporter-bloat"
  | "worker-pool-unconstrained";

export interface Gate0Divergence {
  readonly kind: Gate0DivergenceKind;
  readonly importerFile: string;
  readonly specifier: string;
  readonly specifierKind: Gate0SpecifierKind;
  readonly jestPath: string | null;
  readonly vitestPath: string | null;
  readonly message: string;
  readonly referenceImporterFile?: string;
  readonly referenceSpecifier?: string;
  readonly referenceKind?: Gate0SpecifierKind;
}

export interface Gate0ResolutionReport {
  readonly pass: boolean;
  readonly packageDir: string;
  readonly totalSpecifiers: number;
  readonly matched: number;
  readonly divergences: readonly Gate0Divergence[];
  readonly formatNotes: readonly string[];
}

export interface Gate0ResolutionOptions {
  readonly repoRoot: string;
  readonly packageSubdir?: string;
  readonly jestConfigPath?: string;
  readonly vitestConfigPath?: string;
  readonly strictFormat?: boolean;
}

export interface Gate0PathClassificationInput {
  readonly kind: Gate0SpecifierKind;
  readonly jestPath: string | null;
  readonly vitestPath: string | null;
}

interface RequireLike {
  (id: string): unknown;
  resolve(id: string): string;
}

type UnknownRecord = Record<string, unknown>;
type UnknownFunction = (...args: unknown[]) => unknown;
type UnknownConstructor = new (...args: unknown[]) => unknown;

interface CanonicalTarget {
  readonly key: string;
  readonly display: string;
  readonly filesystemPath: string | null;
}

interface ResolutionRow extends Gate0ModuleSpecifier {
  readonly index: number;
  readonly logicalKey: string;
  readonly jestTarget: CanonicalTarget | null;
  readonly vitestTarget: CanonicalTarget | null;
}

export class Gate0SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Gate0SetupError";
  }
}

const MOCK_CALLS = new Set([
  "jest.mock",
  "vi.mock",
  "jest.doMock",
  "vi.doMock",
  "jest.requireActual",
  "vi.importActual",
  "jest.requireMock",
  "vi.importMock",
]);

const SOURCE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

const EXCLUDED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "__fixtures__",
  ".git",
]);

const EXCLUDED_CONFIG_FILE =
  /^(?:jest|vitest|vite|eslint|babel|rollup|tsup|webpack|prettier|postcss|tailwind)\.config\.[^/]+$/i;

function scriptKindFor(file: string): ts.ScriptKind {
  switch (path.extname(file).toLowerCase()) {
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".tsx":
      return ts.ScriptKind.TSX;
    default:
      return ts.ScriptKind.TS;
  }
}

function staticStringLiteral(node: ts.Expression): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return undefined;
}

function accessText(node: ts.Expression): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (!ts.isPropertyAccessExpression(node)) return undefined;
  const left = accessText(node.expression);
  if (left === undefined) return undefined;
  return `${left}.${node.name.text}`;
}

function pushSpecifier(
  rows: Gate0ModuleSpecifier[],
  importerFile: string,
  node: ts.Expression,
  kind: Gate0SpecifierKind,
): void {
  const specifier = staticStringLiteral(node);
  if (specifier !== undefined && specifier.length > 0) {
    rows.push({ importerFile, specifier, kind });
  }
}

export function extractModuleSpecifiers(
  importerFile: string,
  source: string,
): Gate0ModuleSpecifier[] {
  const sourceFile = ts.createSourceFile(
    importerFile,
    source,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(importerFile),
  );
  const rows: Gate0ModuleSpecifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
        pushSpecifier(rows, importerFile, node.moduleSpecifier, "import");
      }
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier !== undefined && !node.isTypeOnly) {
        pushSpecifier(rows, importerFile, node.moduleSpecifier, "import");
      }
    } else if (ts.isCallExpression(node)) {
      const first = node.arguments[0];
      if (first !== undefined) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          pushSpecifier(rows, importerFile, first, "import");
        } else if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === "require"
        ) {
          pushSpecifier(rows, importerFile, first, "require");
        } else {
          const callee = accessText(node.expression);
          if (callee !== undefined && MOCK_CALLS.has(callee)) {
            pushSpecifier(rows, importerFile, first, "mock");
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return rows;
}

export const extractSpecifiersFromSource = extractModuleSpecifiers;

async function collectSourceFiles(packageDir: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRECTORIES.has(entry.name)) await walk(absolute);
        continue;
      }
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        const target = await stat(absolute).catch(() => null);
        isFile = target?.isFile() === true;
      }
      if (
        isFile &&
        !EXCLUDED_CONFIG_FILE.test(entry.name) &&
        SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
      ) {
        files.push(absolute);
      }
    }
  };
  await walk(packageDir);
  return files.sort((left, right) => left.localeCompare(right));
}

export async function scanModuleSpecifiers(
  packageDir: string,
): Promise<Gate0ModuleSpecifier[]> {
  const rows: Gate0ModuleSpecifier[] = [];
  for (const file of await collectSourceFiles(packageDir)) {
    rows.push(...extractModuleSpecifiers(file, await readFile(file, "utf8")));
  }
  return rows;
}

export function normalizeBuiltinSpecifier(
  specifier: string,
): string | undefined {
  const bare = specifier.startsWith("node:")
    ? specifier.slice("node:".length)
    : specifier;
  return isBuiltin(bare) ? bare : undefined;
}

function stripQueryAndHash(id: string): string {
  const query = id.indexOf("?");
  const hash = id.indexOf("#");
  const end = [query, hash]
    .filter((index) => index >= 0)
    .reduce((minimum, index) => Math.min(minimum, index), id.length);
  return id.slice(0, end);
}

function canonicalFilesystemPath(filePath: string): CanonicalTarget | null {
  try {
    const real = realpathSync(filePath);
    return {
      key: `file:${real}`,
      display: real,
      filesystemPath: real,
    };
  } catch {
    return null;
  }
}

function builtinTarget(name: string): CanonicalTarget {
  return {
    key: `builtin:${name}`,
    display: `node:${name}`,
    filesystemPath: null,
  };
}

function virtualTarget(id: string): CanonicalTarget {
  return {
    key: `virtual:${id}`,
    display: id,
    filesystemPath: null,
  };
}

function decodeUriPath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function hasUrlScheme(id: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(id);
}

function canonicalizeJestResult(resolved: string): CanonicalTarget | null {
  const clean = stripQueryAndHash(resolved);
  const builtin = normalizeBuiltinSpecifier(clean);
  if (builtin !== undefined) return builtinTarget(builtin);
  if (hasUrlScheme(clean) && !clean.startsWith("file://")) {
    return virtualTarget(clean);
  }
  const filePath = clean.startsWith("file://") ? fileURLToPath(clean) : clean;
  return canonicalFilesystemPath(filePath);
}

function canonicalizeViteResult(result: string): CanonicalTarget | null {
  const clean = stripQueryAndHash(result);
  if (clean.length === 0) return null;
  const builtin = normalizeBuiltinSpecifier(clean);
  if (builtin !== undefined) return builtinTarget(builtin);
  if (
    clean.startsWith("\0") ||
    clean.startsWith("/@id/") ||
    clean.includes("__x00__")
  ) {
    return virtualTarget(clean.replaceAll("\0", ""));
  }
  if (clean.startsWith("file://")) {
    return canonicalFilesystemPath(fileURLToPath(clean));
  }
  if (hasUrlScheme(clean) && !clean.startsWith("/")) {
    return virtualTarget(clean);
  }
  const fsPath = clean.startsWith("/@fs/")
    ? decodeUriPath(clean.slice("/@fs".length))
    : decodeUriPath(clean);
  if (!path.isAbsolute(fsPath)) return virtualTarget(clean);
  return canonicalFilesystemPath(fsPath);
}

function targetKey(target: CanonicalTarget | null): string | null {
  return target?.key ?? null;
}

function sameTarget(
  left: CanonicalTarget | null,
  right: CanonicalTarget | null,
): boolean {
  return targetKey(left) === targetKey(right);
}

function classificationPath(target: CanonicalTarget | null): string | null {
  if (target === null) return null;
  return target.filesystemPath ?? target.display;
}

function pathSegments(filePath: string): string[] {
  return filePath
    .toLowerCase()
    .split(/[\\/]+/)
    .filter((part) => part.length > 0);
}

function isSourceLike(filePath: string): boolean {
  const extension = path.extname(filePath).toLowerCase();
  return (
    pathSegments(filePath).includes("src") ||
    extension === ".ts" ||
    extension === ".tsx" ||
    extension === ".mts" ||
    extension === ".cts"
  );
}

function isCompiledLike(filePath: string): boolean {
  const extension = path.extname(filePath).toLowerCase();
  const segments = pathSegments(filePath);
  return (
    segments.includes("dist") ||
    segments.includes("lib") ||
    segments.includes("build") ||
    extension === ".js" ||
    extension === ".cjs" ||
    extension === ".mjs"
  );
}

function isCjsEntrypoint(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith(".cjs") ||
    lower.endsWith(".cjs.js") ||
    pathSegments(filePath).includes("cjs") ||
    pathSegments(filePath).includes("require")
  );
}

function isEsmEntrypoint(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const segments = pathSegments(filePath);
  return (
    lower.endsWith(".mjs") ||
    lower.endsWith(".esm.js") ||
    segments.includes("esm") ||
    segments.includes("import")
  );
}

function canonicalPackageTarget(
  packageRoot: string,
  target: string,
): string | null {
  if (!target.startsWith("./") && !target.startsWith("../")) return null;
  const resolved = path.resolve(packageRoot, target);
  try {
    return realpathSync(resolved);
  } catch {
    return path.normalize(resolved);
  }
}

function collectConditionalExportTargets(
  value: unknown,
  inheritedCondition: "import" | "require" | null,
  packageRoot: string,
  importTargets: Set<string>,
  requireTargets: Set<string>,
): void {
  if (typeof value === "string") {
    const target = canonicalPackageTarget(packageRoot, value);
    if (target !== null && inheritedCondition === "import") {
      importTargets.add(target);
    } else if (target !== null && inheritedCondition === "require") {
      requireTargets.add(target);
    }
    return;
  }
  if (!isUnknownArray(value) && asRecord(value) === undefined) return;
  if (isUnknownArray(value)) {
    for (const row of value) {
      collectConditionalExportTargets(
        row,
        inheritedCondition,
        packageRoot,
        importTargets,
        requireTargets,
      );
    }
    return;
  }
  const record = asRecord(value);
  if (record === undefined) return;
  for (const [key, row] of Object.entries(record)) {
    if (key === "types") continue;
    const condition =
      key === "import" || key === "require" ? key : inheritedCondition;
    collectConditionalExportTargets(
      row,
      condition,
      packageRoot,
      importTargets,
      requireTargets,
    );
  }
}

function packageExportFormatTargets(packageInfo: PackageInfo): {
  readonly importTargets: ReadonlySet<string>;
  readonly requireTargets: ReadonlySet<string>;
} {
  const importTargets = new Set<string>();
  const requireTargets = new Set<string>();
  collectConditionalExportTargets(
    packageInfo.exportsValue,
    null,
    packageInfo.root,
    importTargets,
    requireTargets,
  );
  return { importTargets, requireTargets };
}

function canonicalExistingPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return path.normalize(filePath);
  }
}

function declaredPackageFile(
  packageInfo: PackageInfo,
  target: string | null,
): string | null {
  if (target === null) return null;
  if (target.startsWith("./") || target.startsWith("../")) {
    return canonicalPackageTarget(packageInfo.root, target);
  }
  if (
    target.startsWith("/") ||
    target.startsWith("\\") ||
    /^[A-Za-z]:[\\/]/.test(target) ||
    path.isAbsolute(target)
  ) {
    return null;
  }
  const resolved = path.resolve(packageInfo.root, target);
  const relative = path.relative(packageInfo.root, resolved);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return null;
  }
  return canonicalExistingPath(resolved);
}

function entrypointFormat(
  filePath: string,
  packageInfo: PackageInfo | null,
): "cjs" | "esm" | null {
  const cjsMarker = isCjsEntrypoint(filePath);
  const esmMarker = isEsmEntrypoint(filePath);
  if (cjsMarker && !esmMarker) return "cjs";
  if (esmMarker && !cjsMarker) return "esm";
  if (packageInfo === null) return null;
  const canonical = canonicalExistingPath(filePath);
  const exportTargets = packageExportFormatTargets(packageInfo);
  if (exportTargets.requireTargets.has(canonical)) return "cjs";
  if (exportTargets.importTargets.has(canonical)) return "esm";
  const moduleTarget = declaredPackageFile(packageInfo, packageInfo.module);
  if (moduleTarget === canonical) return "esm";
  const mainTarget = declaredPackageFile(packageInfo, packageInfo.main);
  if (mainTarget === canonical) {
    return packageInfo.type === "module" ? "esm" : "cjs";
  }
  if (path.extname(filePath).toLowerCase() === ".js") {
    if (packageInfo.type === "module") return "esm";
    if (packageInfo.type === null || packageInfo.type === "commonjs") {
      return "cjs";
    }
  }
  return null;
}

interface PackageInfo {
  readonly root: string;
  readonly name: string | null;
  readonly version: string | null;
  readonly nodeModulesDir: string | null;
  readonly type: string | null;
  readonly main: string | null;
  readonly module: string | null;
  readonly exportsValue: unknown;
}

function readPackageInfo(packageRoot: string): PackageInfo {
  let name: string | null = null;
  let version: string | null = null;
  let type: string | null = null;
  let main: string | null = null;
  let module: string | null = null;
  let exportsValue: unknown;
  try {
    const decoded: unknown = JSON.parse(
      readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    );
    const record =
      typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)
        ? (decoded as UnknownRecord)
        : undefined;
    if (typeof record?.name === "string") name = record.name;
    if (typeof record?.version === "string") version = record.version;
    if (typeof record?.type === "string") type = record.type;
    if (typeof record?.main === "string") main = record.main;
    if (typeof record?.module === "string") module = record.module;
    exportsValue = record?.exports;
  } catch {}
  const segments = packageRoot.split(path.sep);
  const nodeModulesIndex = segments.lastIndexOf("node_modules");
  const nodeModulesDir =
    nodeModulesIndex >= 0
      ? segments.slice(0, nodeModulesIndex + 1).join(path.sep)
      : null;
  return {
    root: packageRoot,
    name,
    version,
    nodeModulesDir,
    type,
    main,
    module,
    exportsValue,
  };
}

function findPackageInfo(filePath: string): PackageInfo | null {
  let directory = path.dirname(filePath);
  let fallback: PackageInfo | null = null;
  for (;;) {
    if (existsSync(path.join(directory, "package.json"))) {
      const info = readPackageInfo(directory);
      if (info.name !== null) return info;
      fallback ??= info;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return fallback;
    directory = parent;
  }
}

export function classifyResolutionPaths(
  input: Gate0PathClassificationInput,
): Gate0DivergenceKind | null {
  const { jestPath, vitestPath } = input;
  if (jestPath === null && vitestPath === null) return null;
  if (jestPath === null) return "unresolved-in-jest";
  if (vitestPath === null) return "unresolved-in-vitest";
  if (jestPath === vitestPath) return null;
  if (input.kind === "mock") return "mock-target-mismatch";

  const jestPackage = findPackageInfo(jestPath);
  const vitestPackage = findPackageInfo(vitestPath);
  const jestFormat = entrypointFormat(jestPath, jestPackage);
  const vitestFormat = entrypointFormat(vitestPath, vitestPackage);
  if (
    jestPackage !== null &&
    vitestPackage !== null &&
    jestPackage.root === vitestPackage.root &&
    jestPackage.nodeModulesDir !== null &&
    ((jestFormat === "cjs" && vitestFormat === "esm") ||
      (jestFormat === "esm" && vitestFormat === "cjs"))
  ) {
    return "cjs-vs-esm-format";
  }

  if (
    (isSourceLike(jestPath) && isCompiledLike(vitestPath)) ||
    (isSourceLike(vitestPath) && isCompiledLike(jestPath))
  ) {
    return "source-vs-dist";
  }

  if (
    jestPackage !== null &&
    vitestPackage !== null &&
    jestPackage.root === vitestPackage.root &&
    ((jestFormat === "cjs" && vitestFormat === "esm") ||
      (jestFormat === "esm" && vitestFormat === "cjs"))
  ) {
    return "cjs-vs-esm-format";
  }

  if (
    jestPackage !== null &&
    vitestPackage !== null &&
    jestPackage.name !== null &&
    jestPackage.name === vitestPackage.name &&
    jestPackage.nodeModulesDir !== null &&
    vitestPackage.nodeModulesDir !== null &&
    jestPackage.nodeModulesDir !== vitestPackage.nodeModulesDir &&
    jestPackage.version !== null &&
    vitestPackage.version !== null &&
    jestPackage.version !== vitestPackage.version
  ) {
    return "version-mismatch";
  }

  return "path-mismatch";
}

function toPosix(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

function displayFilesystemPath(repoRoot: string, filePath: string): string {
  const relative = path.relative(repoRoot, filePath);
  if (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  ) {
    return toPosix(relative);
  }
  return toPosix(filePath);
}

function formatTarget(
  repoRoot: string,
  target: CanonicalTarget | null,
): string | null {
  if (target === null) return null;
  if (target.filesystemPath !== null) {
    return displayFilesystemPath(repoRoot, target.filesystemPath);
  }
  return target.display;
}

function displayImporter(repoRoot: string, importerFile: string): string {
  return displayFilesystemPath(repoRoot, importerFile);
}

function divergenceMessage(
  kind: Gate0DivergenceKind,
  specifier: string,
  importerFile: string,
  jestPath: string | null,
  vitestPath: string | null,
): string {
  const jestDisplay = jestPath ?? "<unresolved>";
  const vitestDisplay = vitestPath ?? "<unresolved>";
  if (kind === "mock-target-mismatch") {
    return `Mock Target Mismatch: ${jestDisplay} vs ${vitestDisplay}`;
  }
  const label =
    kind === "source-vs-dist"
      ? "Source-vs-Dist Drift"
      : kind === "cjs-vs-esm-format"
        ? "CJS-vs-ESM Format Drift"
        : kind === "version-mismatch"
          ? "Version Mismatch"
          : kind === "unresolved-in-vitest"
            ? "Unresolved in Vitest"
            : kind === "unresolved-in-jest"
              ? "Unresolved in Jest"
              : "Path Mismatch";
  return `${label} [${specifier} from ${importerFile}]: ${jestDisplay} vs ${vitestDisplay}`;
}

function stripKnownModuleSuffix(filePath: string): string {
  let clean = stripQueryAndHash(filePath);
  const extension = path.extname(clean).toLowerCase();
  if (SOURCE_EXTENSIONS.has(extension)) {
    clean = clean.slice(0, -extension.length);
  }
  if (clean.endsWith(`${path.sep}index`) || clean.endsWith("/index")) {
    clean = clean.slice(0, -"/index".length);
  }
  return clean;
}

function logicalModuleKey(importerFile: string, specifier: string): string {
  const clean = stripQueryAndHash(specifier);
  if (clean.startsWith("./") || clean.startsWith("../") || clean === ".") {
    return `file:${stripKnownModuleSuffix(path.resolve(path.dirname(importerFile), clean))}`;
  }
  if (path.isAbsolute(clean)) {
    return `file:${stripKnownModuleSuffix(path.normalize(clean))}`;
  }
  return `bare:${clean}`;
}

function makeDivergence(
  row: ResolutionRow,
  kind: Gate0DivergenceKind,
  repoRoot: string,
  reference?: ResolutionRow,
): Gate0Divergence {
  const jestPath = formatTarget(repoRoot, row.jestTarget);
  const vitestPath = formatTarget(repoRoot, row.vitestTarget);
  const importerFile = displayImporter(repoRoot, row.importerFile);
  const base = {
    kind,
    importerFile,
    specifier: row.specifier,
    specifierKind: row.kind,
    jestPath,
    vitestPath,
    message: divergenceMessage(
      kind,
      row.specifier,
      importerFile,
      jestPath,
      vitestPath,
    ),
  };
  if (reference === undefined) return base;
  return {
    ...base,
    referenceImporterFile: displayImporter(repoRoot, reference.importerFile),
    referenceSpecifier: reference.specifier,
    referenceKind: reference.kind,
  };
}

function directDivergence(
  row: ResolutionRow,
  repoRoot: string,
): Gate0Divergence | null {
  if (sameTarget(row.jestTarget, row.vitestTarget)) return null;
  const kind = classifyResolutionPaths({
    kind: row.kind,
    jestPath: classificationPath(row.jestTarget),
    vitestPath: classificationPath(row.vitestTarget),
  });
  if (kind === null) return null;
  return makeDivergence(row, kind, repoRoot);
}

function mockReferenceDivergence(
  rows: readonly ResolutionRow[],
  directFailures: ReadonlySet<number>,
  repoRoot: string,
): readonly {
  readonly row: ResolutionRow;
  readonly divergence: Gate0Divergence;
}[] {
  const out: {
    readonly row: ResolutionRow;
    readonly divergence: Gate0Divergence;
  }[] = [];
  for (const row of rows) {
    if (row.kind !== "mock" || directFailures.has(row.index)) continue;
    const reference = rows.find(
      (candidate) =>
        candidate.kind !== "mock" &&
        candidate.logicalKey === row.logicalKey &&
        candidate.index !== row.index &&
        (!sameTarget(candidate.jestTarget, row.jestTarget) ||
          !sameTarget(candidate.vitestTarget, row.vitestTarget)),
    );
    if (reference === undefined) continue;
    const divergence = makeDivergence(
      row,
      "mock-target-mismatch",
      repoRoot,
      reference,
    );
    out.push({
      row,
      divergence: {
        ...divergence,
        message: `Mock Target Mismatch: ${
          formatTarget(repoRoot, row.vitestTarget) ?? "<unresolved>"
        } vs ${
          formatTarget(repoRoot, reference.vitestTarget) ?? "<unresolved>"
        }`,
      },
    });
  }
  return out;
}

function asRecord(value: unknown): UnknownRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as UnknownRecord;
}

function functionProperty(
  value: unknown,
  property: string,
): UnknownFunction | undefined {
  const record = asRecord(value);
  const direct = record?.[property];
  if (typeof direct === "function") return direct as UnknownFunction;
  const defaultRecord = asRecord(record?.default);
  const inherited = defaultRecord?.[property];
  if (typeof inherited === "function") return inherited as UnknownFunction;
  return undefined;
}

function constructorProperty(
  value: unknown,
  property: string,
): UnknownConstructor | undefined {
  const record = asRecord(value);
  const direct = record?.[property];
  if (typeof direct === "function") return direct as UnknownConstructor;
  return undefined;
}

function requireAt(fileOrDirectory: string): RequireLike {
  return createRequire(fileOrDirectory) as RequireLike;
}

function resolveModuleFrom(
  baseDir: string,
  moduleName: string,
): { readonly filePath: string; readonly requireModule: RequireLike } | null {
  const requireModule = requireAt(path.join(baseDir, "package.json"));
  try {
    return { filePath: requireModule.resolve(moduleName), requireModule };
  } catch {
    return null;
  }
}

function nearestPackageJson(startFile: string): string | null {
  let directory = path.dirname(startFile);
  for (;;) {
    const candidate = path.join(directory, "package.json");
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function resolveFromPackageContaining(
  containingFile: string,
  moduleName: string,
): { readonly filePath: string; readonly requireModule: RequireLike } | null {
  const packageJson = nearestPackageJson(containingFile);
  if (packageJson === null) return null;
  const requireModule = requireAt(packageJson);
  try {
    return {
      filePath: requireModule.resolve(moduleName),
      requireModule: requireAt(packageJson),
    };
  } catch {
    return null;
  }
}

function uniqueDirectories(rows: readonly string[]): string[] {
  return [...new Set(rows)];
}

function resolveTargetModule(
  moduleName: string,
  packageDir: string,
  repoRoot: string,
  hostPackages: readonly string[] = [],
): { readonly filePath: string; readonly requireModule: RequireLike } | null {
  const bases = uniqueDirectories([packageDir, repoRoot]);
  for (const base of bases) {
    const direct = resolveModuleFrom(base, moduleName);
    if (direct !== null) return direct;
  }
  for (const hostPackage of hostPackages) {
    for (const base of bases) {
      const host = resolveModuleFrom(base, hostPackage);
      if (host === null) continue;
      const hostPackageJson = nearestPackageJson(host.filePath);
      if (hostPackageJson === null) continue;
      const hostRequire = requireAt(hostPackageJson);
      try {
        return {
          filePath: hostRequire.resolve(moduleName),
          requireModule: hostRequire,
        };
      } catch {}
    }
  }
  return null;
}

function loadResolvedCjs(
  resolution: {
    readonly filePath: string;
    readonly requireModule: RequireLike;
  },
  moduleName: string,
): unknown {
  try {
    return resolution.requireModule(resolution.filePath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Gate0SetupError(
      `cannot load ${moduleName} at ${resolution.filePath}: ${detail}`,
    );
  }
}

function resolveJestConfig(
  packageDir: string,
  repoRoot: string,
): { readonly filePath: string; readonly requireModule: RequireLike } {
  const direct = resolveTargetModule("jest-config", packageDir, repoRoot);
  if (direct !== null) return direct;
  const jestResolution = resolveTargetModule("jest", packageDir, repoRoot);
  if (jestResolution !== null) {
    for (const chain of [["@jest/core"], ["jest-cli"], []] as const) {
      let containingFile = jestResolution.filePath;
      let chainResolved = true;
      for (const link of chain) {
        const next = resolveFromPackageContaining(containingFile, link);
        if (next === null) {
          chainResolved = false;
          break;
        }
        containingFile = next.filePath;
      }
      if (!chainResolved) continue;
      const resolved = resolveFromPackageContaining(
        containingFile,
        "jest-config",
      );
      if (resolved !== null) return resolved;
    }
  }
  const coreResolution = resolveTargetModule(
    "@jest/core",
    packageDir,
    repoRoot,
  );
  if (coreResolution !== null) {
    const resolved = resolveFromPackageContaining(
      coreResolution.filePath,
      "jest-config",
    );
    if (resolved !== null) return resolved;
  }
  throw new Gate0SetupError(
    `cannot resolve jest-config from ${packageDir} or ${repoRoot}`,
  );
}

function resolveJestResolve(
  jestConfigFile: string,
  packageDir: string,
  repoRoot: string,
): { readonly filePath: string; readonly requireModule: RequireLike } {
  const sibling = resolveFromPackageContaining(jestConfigFile, "jest-resolve");
  if (sibling !== null) return sibling;
  const direct = resolveTargetModule("jest-resolve", packageDir, repoRoot);
  if (direct !== null) return direct;
  throw new Gate0SetupError(
    `cannot resolve jest-resolve from ${packageDir} or ${repoRoot}`,
  );
}

function directoryExists(directory: string): boolean {
  try {
    return statSync(directory).isDirectory();
  } catch {
    return false;
  }
}

function pnpmNodePathEntriesFor(filePath: string): readonly string[] {
  const segments = path.resolve(filePath).split(path.sep);
  const pnpmIndex = segments.lastIndexOf(".pnpm");
  if (pnpmIndex < 0) return [];
  const entries: string[] = [];
  const packageJson = nearestPackageJson(filePath);
  if (packageJson !== null) {
    entries.push(path.join(path.dirname(packageJson), "node_modules"));
  }
  if (segments[pnpmIndex + 2] === "node_modules") {
    entries.push(segments.slice(0, pnpmIndex + 3).join(path.sep));
  }
  entries.push(
    path.join(segments.slice(0, pnpmIndex + 1).join(path.sep), "node_modules"),
  );
  return [...new Set(entries)].filter(directoryExists);
}

function withPnpmNodePath<T>(
  resolutionFiles: readonly string[],
  callback: () => T,
): T {
  const entries = [
    ...new Set(resolutionFiles.flatMap((file) => pnpmNodePathEntriesFor(file))),
  ];
  if (entries.length === 0) return callback();
  const original = process.env.NODE_PATH;
  process.env.NODE_PATH = [
    ...entries,
    ...(original === undefined || original.length === 0
      ? []
      : original.split(path.delimiter).filter((row) => row.length > 0)),
  ].join(path.delimiter);
  try {
    return callback();
  } finally {
    if (original === undefined) delete process.env.NODE_PATH;
    else process.env.NODE_PATH = original;
  }
}

async function importTargetModule(
  moduleName: string,
  packageDir: string,
  repoRoot: string,
  hostPackages: readonly string[] = [],
): Promise<unknown> {
  const resolution = resolveTargetModule(
    moduleName,
    packageDir,
    repoRoot,
    hostPackages,
  );
  if (resolution === null) {
    throw new Gate0SetupError(
      `cannot resolve ${moduleName} from ${packageDir} or ${repoRoot}`,
    );
  }
  try {
    return (await import(pathToFileURL(resolution.filePath).href)) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Gate0SetupError(
      `cannot load ${moduleName} at ${resolution.filePath}: ${detail}`,
    );
  }
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function stringArray(value: unknown): string[] | undefined {
  if (!isUnknownArray(value)) return undefined;
  if (!value.every((row): row is string => typeof row === "string")) {
    return undefined;
  }
  return [...value];
}

function mapperRows(value: unknown): readonly {
  readonly regex: RegExp;
  readonly moduleName: string | readonly string[];
}[] {
  if (!isUnknownArray(value)) return [];
  const rows: {
    readonly regex: RegExp;
    readonly moduleName: string | readonly string[];
  }[] = [];
  for (const row of value) {
    if (!isUnknownArray(row) || row.length !== 2) continue;
    const [regexSource, moduleName] = row;
    if (typeof regexSource !== "string") continue;
    if (typeof moduleName === "string") {
      rows.push({ regex: new RegExp(regexSource), moduleName });
    } else if (
      isUnknownArray(moduleName) &&
      moduleName.every((part): part is string => typeof part === "string")
    ) {
      rows.push({
        regex: new RegExp(regexSource),
        moduleName: [...moduleName],
      });
    }
  }
  return rows;
}

interface JestResolverInstance {
  resolveModule(
    from: string,
    moduleName: string,
    options?: { readonly conditions?: readonly string[] },
  ): unknown;
}

async function readJestProjectConfig(
  jestConfigModule: unknown,
  packageDir: string,
  jestConfigPath: string | undefined,
): Promise<UnknownRecord> {
  const readConfig = functionProperty(jestConfigModule, "readConfig");
  if (readConfig === undefined) {
    throw new Gate0SetupError("target jest-config does not export readConfig");
  }
  const argv: UnknownRecord = { _: [], $0: "jest" };
  if (jestConfigPath !== undefined) argv.config = jestConfigPath;
  let parsed: unknown;
  try {
    parsed = await readConfig(argv, packageDir);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Gate0SetupError(
      `target jest config could not be read: ${detail}`,
    );
  }
  const projectConfig = asRecord(parsed)?.projectConfig;
  const record = asRecord(projectConfig);
  if (record === undefined) {
    throw new Gate0SetupError(
      "target jest-config did not return projectConfig",
    );
  }
  return record;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

async function createJestResolver(
  packageDir: string,
  repoRoot: string,
  jestConfigPath: string | undefined,
): Promise<JestResolverInstance> {
  const jestConfigResolution = resolveJestConfig(packageDir, repoRoot);
  const jestResolveResolution = resolveJestResolve(
    jestConfigResolution.filePath,
    packageDir,
    repoRoot,
  );
  const { jestConfigModule, jestResolveModule } = withPnpmNodePath(
    [jestConfigResolution.filePath, jestResolveResolution.filePath],
    () => ({
      jestConfigModule: loadResolvedCjs(jestConfigResolution, "jest-config"),
      jestResolveModule: loadResolvedCjs(jestResolveResolution, "jest-resolve"),
    }),
  );
  const projectConfig = await readJestProjectConfig(
    jestConfigModule,
    packageDir,
    jestConfigPath,
  );
  const resolverConstructor =
    constructorProperty(jestResolveModule, "default") ??
    (typeof jestResolveModule === "function"
      ? (jestResolveModule as UnknownConstructor)
      : undefined);
  if (resolverConstructor === undefined) {
    throw new Gate0SetupError("target jest-resolve does not export Resolver");
  }
  const moduleFileExtensions = stringArray(
    projectConfig.moduleFileExtensions,
  ) ?? ["js", "mjs", "cjs", "jsx", "ts", "tsx", "json", "node"];
  const haste = asRecord(projectConfig.haste);
  const resolverOptions = {
    defaultPlatform: optionalString(haste?.defaultPlatform),
    extensions: moduleFileExtensions.map((extension) =>
      extension.startsWith(".") ? extension : `.${extension}`,
    ),
    hasCoreModules: true,
    moduleDirectories: stringArray(projectConfig.moduleDirectories) ?? [
      "node_modules",
    ],
    moduleNameMapper: mapperRows(projectConfig.moduleNameMapper),
    modulePaths: stringArray(projectConfig.modulePaths),
    platforms: stringArray(haste?.platforms),
    resolver: optionalString(projectConfig.resolver),
    rootDir: optionalString(projectConfig.rootDir) ?? packageDir,
  };
  const moduleMap = {
    getModule: () => undefined,
    getPackage: () => undefined,
    getMockModule: () => undefined,
  };
  try {
    return new resolverConstructor(
      moduleMap,
      resolverOptions,
    ) as JestResolverInstance;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Gate0SetupError(
      `target jest resolver failed to initialize: ${detail}`,
    );
  }
}

interface ViteServerLike {
  readonly pluginContainer: {
    readonly resolveId: (
      specifier: string,
      importer: string,
      options?: { readonly ssr?: boolean },
    ) => Promise<unknown>;
  };
  close(): Promise<void> | void;
}

function asViteServer(value: unknown): ViteServerLike {
  const record = asRecord(value);
  const container = asRecord(record?.pluginContainer);
  if (
    typeof container?.resolveId !== "function" ||
    typeof record?.close !== "function"
  ) {
    throw new Gate0SetupError(
      "target vite createServer did not expose pluginContainer.resolveId",
    );
  }
  return value as ViteServerLike;
}

function viteIdFromResult(result: unknown): string | undefined {
  if (typeof result === "string") return result;
  const record = asRecord(result);
  if (typeof record?.id === "string") return record.id;
  return undefined;
}

async function resolveWithVitest(
  specifiers: readonly Gate0ModuleSpecifier[],
  packageDir: string,
  repoRoot: string,
  vitestConfigPath: string | undefined,
): Promise<readonly (CanonicalTarget | null)[]> {
  const viteModule = await importTargetModule("vite", packageDir, repoRoot, [
    "vitest",
  ]);
  const createServer = functionProperty(viteModule, "createServer");
  if (createServer === undefined) {
    throw new Gate0SetupError("target vite does not export createServer");
  }
  const inlineConfig: UnknownRecord = {
    root: packageDir,
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
  };
  if (vitestConfigPath !== undefined)
    inlineConfig.configFile = vitestConfigPath;
  let server: ViteServerLike | undefined;
  try {
    server = asViteServer(await createServer(inlineConfig));
    const out: (CanonicalTarget | null)[] = [];
    for (const row of specifiers) {
      const builtin = normalizeBuiltinSpecifier(row.specifier);
      if (builtin !== undefined) {
        out.push(builtinTarget(builtin));
        continue;
      }
      try {
        const result = await server.pluginContainer.resolveId(
          row.specifier,
          row.importerFile,
          { ssr: true },
        );
        const id = viteIdFromResult(result);
        out.push(id === undefined ? null : canonicalizeViteResult(id));
      } catch {
        out.push(null);
      }
    }
    return out;
  } catch (error) {
    if (error instanceof Gate0SetupError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Gate0SetupError(`target vite server failed: ${detail}`);
  } finally {
    if (server !== undefined) await server.close();
  }
}

function resolveWithJest(
  specifiers: readonly Gate0ModuleSpecifier[],
  resolver: JestResolverInstance,
): readonly (CanonicalTarget | null)[] {
  return specifiers.map((row) => {
    const builtin = normalizeBuiltinSpecifier(row.specifier);
    if (builtin !== undefined) return builtinTarget(builtin);
    try {
      const resolved = resolver.resolveModule(row.importerFile, row.specifier);
      if (typeof resolved === "string") {
        return canonicalizeJestResult(resolved);
      }
    } catch {}
    if (row.kind !== "require") {
      try {
        const esmResolved = resolver.resolveModule(
          row.importerFile,
          row.specifier,
          { conditions: ["import", "node", "default"] },
        );
        if (typeof esmResolved === "string") {
          return canonicalizeJestResult(esmResolved);
        }
      } catch {}
    }
    return null;
  });
}

function existingConfigFile(
  explicitPath: string | undefined,
  candidates: readonly string[],
): string | undefined {
  if (explicitPath !== undefined) {
    const resolved = path.resolve(explicitPath);
    if (!existsSync(resolved)) {
      throw new Gate0SetupError(`config file does not exist: ${explicitPath}`);
    }
    return realpathSync(resolved);
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return realpathSync(candidate);
  }
  return undefined;
}

function discoverJestConfig(
  packageDir: string,
  repoRoot: string,
  explicitPath: string | undefined,
): string | undefined {
  const extensions = [".js", ".cjs", ".mjs", ".ts", ".cts", ".mts", ".json"];
  const candidates = [packageDir, repoRoot].flatMap((base) =>
    extensions.map((extension) => path.join(base, `jest.config${extension}`)),
  );
  return existingConfigFile(explicitPath, candidates);
}

function discoverVitestConfig(
  packageDir: string,
  explicitPath: string | undefined,
): string | undefined {
  const extensions = [".mts", ".ts", ".mjs", ".js", ".cts", ".cjs"];
  const candidates = extensions.map((extension) =>
    path.join(packageDir, `vitest.config${extension}`),
  );
  return existingConfigFile(explicitPath, candidates);
}

function pathInsideDirectory(directory: string, filePath: string): boolean {
  const relative = path.relative(directory, filePath);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function specifierReferencesPackage(
  specifier: string,
  packageName: string,
): boolean {
  return specifier === packageName || specifier.startsWith(`${packageName}/`);
}

function isBenignThirdPartyMockFormatShift(
  row: ResolutionRow,
  rows: readonly ResolutionRow[],
): boolean {
  const jestFile = row.jestTarget?.filesystemPath ?? null;
  const vitestFile = row.vitestTarget?.filesystemPath ?? null;
  if (jestFile === null || vitestFile === null) return false;
  const jestPackage = findPackageInfo(jestFile);
  const vitestPackage = findPackageInfo(vitestFile);
  if (
    jestPackage === null ||
    vitestPackage === null ||
    jestPackage.root !== vitestPackage.root ||
    jestPackage.nodeModulesDir === null ||
    vitestPackage.nodeModulesDir === null ||
    jestPackage.name === null ||
    jestPackage.name !== vitestPackage.name ||
    jestPackage.version === null ||
    jestPackage.version !== vitestPackage.version
  ) {
    return false;
  }
  if (
    (isSourceLike(jestFile) && isCompiledLike(vitestFile)) ||
    (isSourceLike(vitestFile) && isCompiledLike(jestFile))
  ) {
    return false;
  }
  if (
    entrypointFormat(jestFile, jestPackage) !== "cjs" ||
    entrypointFormat(vitestFile, vitestPackage) !== "esm"
  ) {
    return false;
  }

  const canonicalVitestKey = row.vitestTarget?.key;
  if (canonicalVitestKey === undefined) return false;
  return rows.every((candidate) => {
    const candidateFile = candidate.vitestTarget?.filesystemPath ?? null;
    const referencesPackage = specifierReferencesPackage(
      candidate.specifier,
      vitestPackage.name ?? "",
    );
    const resolvesInsidePackage =
      candidateFile !== null &&
      pathInsideDirectory(vitestPackage.root, candidateFile);
    if (!referencesPackage && !resolvesInsidePackage) return true;
    return candidate.vitestTarget?.key === canonicalVitestKey;
  });
}

function isBenignThirdPartyFormatShift(
  row: ResolutionRow,
  vitestFormatsByPackageRoot: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const jestFile = row.jestTarget?.filesystemPath ?? null;
  const vitestFile = row.vitestTarget?.filesystemPath ?? null;
  if (jestFile === null || vitestFile === null) return false;
  const jestPackage = findPackageInfo(jestFile);
  const vitestPackage = findPackageInfo(vitestFile);
  if (
    jestPackage === null ||
    vitestPackage === null ||
    jestPackage.root !== vitestPackage.root ||
    jestPackage.nodeModulesDir === null ||
    vitestPackage.nodeModulesDir === null
  ) {
    return false;
  }
  const formatsInVitest = vitestFormatsByPackageRoot.get(vitestPackage.root);
  return formatsInVitest !== undefined && formatsInVitest.size <= 1;
}

const FILE_COVERAGE_REPORTERS = new Set([
  "html",
  "html-spa",
  "clover",
  "cobertura",
  "json",
  "json-summary",
  "lcov",
  "lcovonly",
  "teamcity",
]);

function checkCoverageSanitizer(
  repoRoot: string,
  packageDir: string,
  jestConfigPath: string | undefined,
  vitestConfigPath: string | undefined,
): Gate0Divergence | null {
  if (vitestConfigPath === undefined) return null;
  let vitestSource: string;
  try {
    vitestSource = readFileSync(vitestConfigPath, "utf8");
  } catch {
    return null;
  }
  const sourceFile = ts.createSourceFile(
    vitestConfigPath,
    vitestSource,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(vitestConfigPath),
  );
  const configuredReporters: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ((ts.isIdentifier(node.name) && node.name.text === "reporter") ||
        (ts.isStringLiteral(node.name) && node.name.text === "reporter"))
    ) {
      if (ts.isStringLiteral(node.initializer)) {
        configuredReporters.push(node.initializer.text);
      } else if (ts.isArrayLiteralExpression(node.initializer)) {
        for (const el of node.initializer.elements) {
          if (ts.isStringLiteral(el)) configuredReporters.push(el.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const fileReporters = configuredReporters.filter((r) =>
    FILE_COVERAGE_REPORTERS.has(r),
  );
  if (fileReporters.length === 0) return null;

  const allowed = new Set<string>();
  const workflowsDir = path.join(repoRoot, ".github", "workflows");
  try {
    for (const entry of readdirSync(workflowsDir)) {
      if (!entry.endsWith(".yml") && !entry.endsWith(".yaml")) continue;
      const text = readFileSync(path.join(workflowsDir, entry), "utf8");
      if (/lcov\.info\b/.test(text)) allowed.add("lcov");
      if (/coverage-final\.json\b/.test(text)) allowed.add("json");
      if (/coverage-summary\.json\b/.test(text)) allowed.add("json-summary");
      if (/clover\.xml\b/.test(text)) allowed.add("clover");
      if (/cobertura-coverage\.xml\b/.test(text)) allowed.add("cobertura");
    }
  } catch {}

  let hasThreshold = false;
  try {
    const pkgText = readFileSync(path.join(packageDir, "package.json"), "utf8");
    if (/"coverageThreshold"\s*:/.test(pkgText)) hasThreshold = true;
  } catch {}
  if (!hasThreshold && jestConfigPath !== undefined) {
    try {
      const jestText = readFileSync(jestConfigPath, "utf8");
      if (/\bcoverageThreshold\b/.test(jestText)) hasThreshold = true;
    } catch {}
  }
  if (allowed.size === 0 && hasThreshold) {
    allowed.add("lcov");
  }

  const bloated = fileReporters.filter((r) => !allowed.has(r));
  if (bloated.length === 0) return null;
  const expected = allowed.size > 0 ? [...allowed].sort() : ["text-summary"];
  const relConfig = displayImporter(repoRoot, vitestConfigPath);
  return {
    kind: "coverage-reporter-bloat",
    importerFile: relConfig,
    specifier: "coverage.reporter",
    specifierKind: "import",
    jestPath: expected.join(", "),
    vitestPath: configuredReporters.join(", "),
    message: `CoverageSanitizer Violation [${relConfig}]: unrequired file-based reporter(s) [${bloated.join(", ")}] — allowed [${expected.join(", ")}]`,
  };
}

// WorkerPoolConstraint (independent of the engine's generator): a Jest worker
// limit the repo sets for CI must survive as `test.maxWorkers` (or
// `fileParallelism: false`) in the Vitest config, or CI runners sized for
// that limit can run out of memory.
type WorkerLimit = { readonly value: number | string; readonly source: string };

function gate0WorkerLimitValue(
  raw: string | undefined,
): number | string | null {
  const value = (raw ?? "").replace(/^["']|["',]+$/g, "");
  if (/^[1-9]\d*$/.test(value)) return Number(value);
  if (/^[1-9]\d*%$/.test(value)) return value;
  return null;
}

function gate0WorkerLimitsInText(text: string, source: string): WorkerLimit[] {
  const limits: WorkerLimit[] = [];
  for (const [lineIndex, line] of text.split(/\r?\n/).entries()) {
    if (line.trimStart().startsWith("#")) continue;
    for (const segment of line.split(/&&|\|\||;|\|/)) {
      const tokens = segment
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((token) => token.replace(/^["']|["',]+$/g, ""));
      if (tokens.some((token) => /^--(inspect|watch)/.test(token))) continue;
      const jest = tokens.some((token) => /(^|\/)jest(\.js)?$/.test(token));
      for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index] ?? "";
        const inline = /^--max(?:Workers|-workers)=(.+)$/.exec(token);
        const value =
          inline !== null
            ? gate0WorkerLimitValue(inline[1])
            : token === "--maxWorkers" || token === "--max-workers"
              ? gate0WorkerLimitValue(tokens[index + 1])
              : jest && token === "-w"
                ? gate0WorkerLimitValue(tokens[index + 1])
                : null;
        if (value !== null) {
          limits.push({ value, source: `${source}:${String(lineIndex + 1)}` });
        }
      }
    }
  }
  return limits;
}

function declaredJestWorkerLimit(
  repoRoot: string,
  packageDir: string,
  jestConfigPath: string | undefined,
): WorkerLimit | null {
  const ciTexts: { source: string; text: string }[] = [];
  for (const dir of [".github/workflows", ".circleci"]) {
    let entries: string[] = [];
    try {
      entries = readdirSync(path.join(repoRoot, dir)).sort();
    } catch {}
    for (const entry of entries) {
      if (!entry.endsWith(".yml") && !entry.endsWith(".yaml")) continue;
      try {
        ciTexts.push({
          source: `${dir}/${entry}`,
          text: readFileSync(path.join(repoRoot, dir, entry), "utf8"),
        });
      } catch {}
    }
  }
  for (const file of [
    ".gitlab-ci.yml",
    ".travis.yml",
    "azure-pipelines.yml",
    "bitbucket-pipelines.yml",
  ]) {
    try {
      ciTexts.push({
        source: file,
        text: readFileSync(path.join(repoRoot, file), "utf8"),
      });
    } catch {}
  }
  const ciText = ciTexts.map((entry) => entry.text).join("\n");
  const limits = ciTexts.flatMap((entry) =>
    gate0WorkerLimitsInText(entry.text, entry.source),
  );
  const manifestDirs = [
    ...new Set([path.resolve(packageDir), path.resolve(repoRoot)]),
  ];
  for (const dir of manifestDirs) {
    let scripts: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(
        readFileSync(path.join(dir, "package.json"), "utf8"),
      );
      const raw =
        typeof parsed === "object" && parsed !== null
          ? (parsed as { scripts?: unknown }).scripts
          : undefined;
      if (typeof raw === "object" && raw !== null) {
        scripts = raw as Record<string, unknown>;
      }
    } catch {}
    for (const [name, body] of Object.entries(scripts)) {
      if (typeof body !== "string") continue;
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const namedByCi = new RegExp(
        `(^|[\\s"'])${escaped}($|[\\s"'])`,
        "m",
      ).test(ciText);
      if (!namedByCi && !["test", "test:ci", "ci"].includes(name)) continue;
      limits.push(
        ...gate0WorkerLimitsInText(
          body,
          `${displayImporter(repoRoot, path.join(dir, "package.json"))}#scripts.${name}`,
        ),
      );
    }
  }
  if (jestConfigPath !== undefined) {
    try {
      const match = /\bmaxWorkers\s*:\s*(\d+|["']\d+%["'])/.exec(
        readFileSync(jestConfigPath, "utf8"),
      );
      const value = gate0WorkerLimitValue(match?.[1]);
      if (value !== null) {
        limits.push({
          value,
          source: displayImporter(repoRoot, jestConfigPath),
        });
      }
    } catch {}
  }
  const integers = limits.filter((limit) => typeof limit.value === "number");
  const pool = integers.length > 0 ? integers : limits;
  if (pool.length === 0) return null;
  return pool.reduce((best, limit) =>
    Number.parseInt(String(limit.value), 10) <
    Number.parseInt(String(best.value), 10)
      ? limit
      : best,
  );
}

function checkWorkerPoolConstraint(
  repoRoot: string,
  packageDir: string,
  jestConfigPath: string | undefined,
  vitestConfigPath: string | undefined,
): Gate0Divergence | null {
  if (vitestConfigPath === undefined) return null;
  const declared = declaredJestWorkerLimit(
    repoRoot,
    packageDir,
    jestConfigPath,
  );
  if (declared === null) return null;
  let vitestSource: string;
  try {
    vitestSource = readFileSync(vitestConfigPath, "utf8");
  } catch {
    return null;
  }
  const sourceFile = ts.createSourceFile(
    vitestConfigPath,
    vitestSource,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(vitestConfigPath),
  );
  const seen: { configured: number | string | null; serial: boolean } = {
    configured: null,
    serial: false,
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
    ) {
      if (node.name.text === "maxWorkers") {
        if (ts.isNumericLiteral(node.initializer)) {
          seen.configured = gate0WorkerLimitValue(node.initializer.text);
        } else if (ts.isStringLiteral(node.initializer)) {
          seen.configured = gate0WorkerLimitValue(node.initializer.text);
        }
      } else if (
        node.name.text === "fileParallelism" &&
        node.initializer.kind === ts.SyntaxKind.FalseKeyword
      ) {
        seen.serial = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const found = seen.configured;
  const satisfied =
    seen.serial ||
    found === declared.value ||
    (typeof found === "number" &&
      typeof declared.value === "number" &&
      found <= declared.value);
  if (satisfied) return null;
  const relConfig = displayImporter(repoRoot, vitestConfigPath);
  const expected = String(declared.value);
  return {
    kind: "worker-pool-unconstrained",
    importerFile: relConfig,
    specifier: "test.maxWorkers",
    specifierKind: "import",
    jestPath: expected,
    vitestPath: found === null ? null : String(found),
    message: `WorkerPoolConstraint Violation [${relConfig}]: Jest runs with at most ${expected} worker(s) (${declared.source}) but the Vitest config ${found === null ? "sets no maxWorkers" : `sets maxWorkers ${String(found)}`}`,
  };
}

// Vitest 1 and 2 derive minWorkers from the CPU count and refuse to start
// ("minThreads and maxThreads must not conflict") when maxWorkers is below
// it, so a maxWorkers there needs a minWorkers no larger than it. Vitest 3
// and 4 start fine with maxWorkers alone.
function declaredVitestMajorFor(
  repoRoot: string,
  packageDir: string,
): number | null {
  for (const dir of [
    ...new Set([path.resolve(packageDir), path.resolve(repoRoot)]),
  ]) {
    try {
      const parsed: unknown = JSON.parse(
        readFileSync(path.join(dir, "package.json"), "utf8"),
      );
      if (typeof parsed !== "object" || parsed === null) continue;
      for (const field of ["devDependencies", "dependencies"]) {
        const deps = (parsed as Record<string, unknown>)[field];
        const range =
          typeof deps === "object" && deps !== null
            ? (deps as Record<string, unknown>).vitest
            : undefined;
        if (typeof range !== "string") continue;
        const match = /(\d+)/.exec(range.replace(/^npm:vitest@/, ""));
        if (match !== null) return Number(match[1]);
      }
    } catch {}
  }
  return null;
}

function checkWorkerPoolStartup(
  repoRoot: string,
  packageDir: string,
  vitestConfigPath: string | undefined,
): Gate0Divergence | null {
  if (vitestConfigPath === undefined) return null;
  const major = declaredVitestMajorFor(repoRoot, packageDir);
  if (major === null || major > 2) return null;
  let vitestSource: string;
  try {
    vitestSource = readFileSync(vitestConfigPath, "utf8");
  } catch {
    return null;
  }
  const sourceFile = ts.createSourceFile(
    vitestConfigPath,
    vitestSource,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(vitestConfigPath),
  );
  const values: { max: number | string | null; min: number | string | null } = {
    max: null,
    min: null,
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      (node.name.text === "maxWorkers" || node.name.text === "minWorkers") &&
      (ts.isNumericLiteral(node.initializer) ||
        ts.isStringLiteral(node.initializer))
    ) {
      const value = gate0WorkerLimitValue(node.initializer.text);
      if (node.name.text === "maxWorkers") values.max = value;
      else values.min = value;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (values.max === null) return null;
  const ok =
    values.min !== null &&
    (typeof values.min !== "number" ||
      typeof values.max !== "number" ||
      values.min <= values.max);
  if (ok) return null;
  const relConfig = displayImporter(repoRoot, vitestConfigPath);
  return {
    kind: "worker-pool-unconstrained",
    importerFile: relConfig,
    specifier: "test.minWorkers",
    specifierKind: "import",
    jestPath: null,
    vitestPath: values.min === null ? null : String(values.min),
    message: `WorkerPoolConstraint Violation [${relConfig}]: Vitest ${String(major)} needs minWorkers <= maxWorkers (${String(values.max)}) or it refuses to start on machines with more CPUs`,
  };
}

export async function runGate0ResolutionParity(
  options: Gate0ResolutionOptions,
): Promise<Gate0ResolutionReport> {
  const repoInput = path.resolve(options.repoRoot);
  if (!existsSync(repoInput)) {
    throw new Gate0SetupError(`repo does not exist: ${options.repoRoot}`);
  }
  const repoRoot = realpathSync(repoInput);
  const packageInput =
    options.packageSubdir === undefined
      ? repoRoot
      : path.resolve(repoRoot, options.packageSubdir);
  if (!existsSync(packageInput)) {
    throw new Gate0SetupError(
      `package directory does not exist: ${options.packageSubdir ?? repoInput}`,
    );
  }
  const packageDir = realpathSync(packageInput);
  const jestConfigPath = discoverJestConfig(
    packageDir,
    repoRoot,
    options.jestConfigPath,
  );
  const vitestConfigPath = discoverVitestConfig(
    packageDir,
    options.vitestConfigPath,
  );
  const specifiers = await scanModuleSpecifiers(packageDir);
  const jestResolver = await createJestResolver(
    packageDir,
    repoRoot,
    jestConfigPath,
  );
  const jestTargets = resolveWithJest(specifiers, jestResolver);
  const vitestTargets = await resolveWithVitest(
    specifiers,
    packageDir,
    repoRoot,
    vitestConfigPath,
  );
  const rows: ResolutionRow[] = specifiers.map((row, index) => ({
    ...row,
    index,
    logicalKey: logicalModuleKey(row.importerFile, row.specifier),
    jestTarget: jestTargets[index] ?? null,
    vitestTarget: vitestTargets[index] ?? null,
  }));
  const vitestFormatsByPackageRoot = new Map<string, Set<string>>();
  for (const row of rows) {
    const vitestFile = row.vitestTarget?.filesystemPath ?? null;
    if (vitestFile === null) continue;
    const pkg = findPackageInfo(vitestFile);
    if (pkg === null) continue;
    const format = entrypointFormat(vitestFile, pkg);
    if (format === null) continue;
    const set = vitestFormatsByPackageRoot.get(pkg.root) ?? new Set<string>();
    set.add(format);
    vitestFormatsByPackageRoot.set(pkg.root, set);
  }
  const divergences: Gate0Divergence[] = [];
  const formatNotes: string[] = [];
  const directFailures = new Set<number>();
  const matchedRows = new Set<number>();
  for (const row of rows) {
    const direct = directDivergence(row, repoRoot);
    if (direct === null) {
      matchedRows.add(row.index);
    } else if (
      options.strictFormat !== true &&
      ((direct.kind === "cjs-vs-esm-format" &&
        isBenignThirdPartyFormatShift(row, vitestFormatsByPackageRoot)) ||
        (direct.kind === "mock-target-mismatch" &&
          isBenignThirdPartyMockFormatShift(row, rows)))
    ) {
      matchedRows.add(row.index);
      formatNotes.push(
        `Info (third-party CJS->ESM shift) [${row.specifier} from ${direct.importerFile}]: ${direct.jestPath ?? "<unresolved>"} -> ${direct.vitestPath ?? "<unresolved>"}`,
      );
    } else {
      directFailures.add(row.index);
      divergences.push(direct);
    }
  }
  const crossMock = mockReferenceDivergence(rows, directFailures, repoRoot);
  divergences.push(...crossMock.map((row) => row.divergence));
  for (const row of crossMock) matchedRows.delete(row.row.index);
  const coverageBloat = checkCoverageSanitizer(
    repoRoot,
    packageDir,
    jestConfigPath,
    vitestConfigPath,
  );
  if (coverageBloat !== null) {
    divergences.push(coverageBloat);
  }
  const workerPool = checkWorkerPoolConstraint(
    repoRoot,
    packageDir,
    jestConfigPath,
    vitestConfigPath,
  );
  if (workerPool !== null) {
    divergences.push(workerPool);
  }
  const workerStartup = checkWorkerPoolStartup(
    repoRoot,
    packageDir,
    vitestConfigPath,
  );
  if (workerStartup !== null) {
    divergences.push(workerStartup);
  }
  const hardCjsDrift = divergences.filter(
    (row) => row.kind === "cjs-vs-esm-format",
  ).length;
  if (hardCjsDrift > 0) {
    formatNotes.push(
      `Dual-package format drift detected in ${String(hardCjsDrift)} resolution(s): Jest and Vitest select different CJS/ESM entrypoints.`,
    );
  }
  return {
    pass: divergences.length === 0,
    packageDir,
    totalSpecifiers: specifiers.length,
    matched: matchedRows.size,
    divergences,
    formatNotes,
  };
}
