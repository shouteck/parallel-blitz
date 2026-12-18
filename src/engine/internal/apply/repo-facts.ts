import { builtinModules, isBuiltin } from "node:module";
import path from "node:path";
import {
  createSourceFile,
  isCallExpression,
  isClassDeclaration,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isNamedExports,
  isPropertyAccessExpression,
  isStringLiteral,
  ScriptTarget,
  SyntaxKind,
  type Node,
} from "typescript";
import { readTextIfExists } from "../fs-utils.js";
import { resolveRelativeImport } from "../test-import-guard.js";
import { scriptKindFor } from "./common.js";

interface RepoBuiltinImportFacts {
  readonly defaultImportedBuiltins: ReadonlySet<string>;
  readonly defaultImportedLocalFiles: ReadonlySet<string>;
  readonly defaultImportedPackages: ReadonlySet<string>;
  readonly builtinSpecifiers: ReadonlyMap<string, ReadonlySet<string>>;
}

const REPO_BUILTIN_SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

const REPO_BUILTIN_SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "lib",
  "coverage",
]);

function canonicalBuiltinName(specifier: string): string {
  return specifier.replace(/^node:/, "");
}

function isNodeBuiltinSpecifier(specifier: string): boolean {
  return (
    isBuiltin(specifier) ||
    builtinModules.includes(canonicalBuiltinName(specifier))
  );
}

function repoBuiltinScanFile(file: string): boolean {
  return (
    REPO_BUILTIN_SOURCE_EXTENSIONS.has(path.posix.extname(file)) &&
    !file.split("/").some((part) => REPO_BUILTIN_SKIPPED_DIRECTORIES.has(part))
  );
}

export async function collectRepoBuiltinImportFacts(
  repoRoot: string,
  files: readonly string[],
  fileSet: ReadonlySet<string>,
): Promise<RepoBuiltinImportFacts> {
  const defaultImportedBuiltins = new Set<string>();
  const defaultImportedLocalFiles = new Set<string>();
  const defaultImportedPackages = new Set<string>();
  const builtinSpecifiers = new Map<string, Set<string>>();
  for (const file of files) {
    if (!repoBuiltinScanFile(file)) continue;
    const kind = scriptKindFor(file);
    if (kind === null) continue;
    const source = await readTextIfExists(path.join(repoRoot, file));
    if (source === null) continue;
    const parsed = createSourceFile(
      file,
      source,
      ScriptTarget.ESNext,
      true,
      kind,
    );
    for (const statement of parsed.statements) {
      if (
        !isImportDeclaration(statement) ||
        statement.importClause?.phaseModifier === SyntaxKind.TypeKeyword ||
        !isStringLiteral(statement.moduleSpecifier)
      ) {
        continue;
      }
      const specifier = statement.moduleSpecifier.text;
      const hasDefaultImport = statement.importClause?.name !== undefined;
      if (isNodeBuiltinSpecifier(specifier)) {
        const bare = canonicalBuiltinName(specifier);
        const specifiers = builtinSpecifiers.get(bare) ?? new Set<string>();
        specifiers.add(specifier);
        builtinSpecifiers.set(bare, specifiers);
        if (hasDefaultImport) {
          defaultImportedBuiltins.add(bare);
        }
      }
      if (hasDefaultImport && specifier.startsWith(".")) {
        const resolved = resolveRelativeImport(file, specifier, fileSet);
        if (resolved !== null) {
          defaultImportedLocalFiles.add(resolved);
        }
      }
      if (
        hasDefaultImport &&
        !specifier.startsWith(".") &&
        !specifier.startsWith("/") &&
        !isNodeBuiltinSpecifier(specifier)
      ) {
        defaultImportedPackages.add(specifier);
      }
    }
  }
  return {
    defaultImportedBuiltins,
    defaultImportedLocalFiles,
    defaultImportedPackages,
    builtinSpecifiers,
  };
}

function mockFactorySpecifiers(source: string, file: string): string[] {
  const kind = scriptKindFor(file);
  if (kind === null) return [];
  const parsed = createSourceFile(
    file,
    source,
    ScriptTarget.ESNext,
    true,
    kind,
  );
  const specifiers = new Set<string>();
  const visit = (node: Node): void => {
    if (
      isCallExpression(node) &&
      node.arguments.length >= 2 &&
      isPropertyAccessExpression(node.expression) &&
      isIdentifier(node.expression.expression) &&
      ["jest", "vi"].includes(node.expression.expression.text) &&
      node.expression.name.text === "mock"
    ) {
      const specifier = node.arguments[0];
      if (
        specifier !== undefined &&
        isStringLiteral(specifier) &&
        (specifier.text.startsWith("./") || specifier.text.startsWith("../"))
      ) {
        specifiers.add(specifier.text);
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return [...specifiers];
}

function hasModifier(node: Node, kind: SyntaxKind): boolean {
  return (
    (node as { modifiers?: readonly { kind: SyntaxKind }[] }).modifiers?.some(
      (modifier) => modifier.kind === kind,
    ) ?? false
  );
}

function targetHasDefaultExport(source: string, file: string): boolean {
  if (path.posix.extname(file) === ".json") return true;
  const kind = scriptKindFor(file);
  if (kind === null) return false;
  const parsed = createSourceFile(
    file,
    source,
    ScriptTarget.ESNext,
    true,
    kind,
  );
  for (const statement of parsed.statements) {
    if (
      isExportAssignment(statement) &&
      (statement as { isExportEquals?: boolean }).isExportEquals !== true
    ) {
      return true;
    }
    if (
      (isFunctionDeclaration(statement) || isClassDeclaration(statement)) &&
      hasModifier(statement, SyntaxKind.ExportKeyword) &&
      hasModifier(statement, SyntaxKind.DefaultKeyword)
    ) {
      return true;
    }
    if (
      isExportDeclaration(statement) &&
      statement.exportClause !== undefined &&
      isNamedExports(statement.exportClause) &&
      statement.exportClause.elements.some(
        (element) => element.name.text === "default",
      )
    ) {
      return true;
    }
  }
  return false;
}

export async function defaultExportMockTargetsForFile(
  repoRoot: string,
  file: string,
  source: string,
  fileSet: ReadonlySet<string>,
): Promise<Set<string>> {
  const targets = new Set<string>();
  for (const specifier of mockFactorySpecifiers(source, file)) {
    const resolved = resolveRelativeImport(file, specifier, fileSet);
    if (resolved === null) continue;
    const target = await readTextIfExists(path.join(repoRoot, resolved));
    if (target !== null && targetHasDefaultExport(target, resolved)) {
      targets.add(specifier);
    }
  }
  return targets;
}

export async function defaultImportedMockTargetsForFile(
  repoRoot: string,
  file: string,
  source: string,
  fileSet: ReadonlySet<string>,
  defaultImportedLocalFiles: ReadonlySet<string>,
): Promise<Set<string>> {
  const targets = new Set<string>();
  for (const specifier of mockFactorySpecifiers(source, file)) {
    const resolved = resolveRelativeImport(file, specifier, fileSet);
    if (resolved === null || !defaultImportedLocalFiles.has(resolved)) {
      continue;
    }
    const target = await readTextIfExists(path.join(repoRoot, resolved));
    if (target !== null && targetHasDefaultExport(target, resolved)) {
      targets.add(specifier);
    }
  }
  return targets;
}
