import { promises as fs } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import path from "node:path";
import {
  createSourceFile,
  isCallExpression,
  isIdentifier,
  isImportDeclaration,
  isStringLiteral,
  ScriptKind,
  ScriptTarget,
  SyntaxKind,
  type Node,
} from "typescript";

export const JEST_FN_GLOBAL_FILE = "vitest.jest-fn-global.mjs";

export function jestFnGlobalFile(): string {
  return [
    'import { vi } from "vitest";',
    "",
    "globalThis.jest ??= {};",
    "globalThis.jest.fn ??= (implementation) =>",
    "  implementation === undefined",
    "    ? vi.fn()",
    "    : vi.fn().mockImplementation(implementation);",
    "",
  ].join("\n");
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  );
}

function containsRelativeModuleLoad(source: string, file: string): boolean {
  const parsed = createSourceFile(
    file,
    source,
    ScriptTarget.ESNext,
    true,
    ScriptKind.JS,
  );
  const visit = (node: Node): boolean => {
    if (
      isImportDeclaration(node) &&
      isStringLiteral(node.moduleSpecifier) &&
      isRelativeSpecifier(node.moduleSpecifier.text)
    ) {
      return true;
    }
    if (isCallExpression(node)) {
      const expression = node.expression;
      const moduleLoad =
        (isIdentifier(expression) && expression.text === "require") ||
        expression.kind === SyntaxKind.ImportKeyword;
      const specifier = node.arguments[0];
      if (
        moduleLoad &&
        specifier !== undefined &&
        isStringLiteral(specifier) &&
        isRelativeSpecifier(specifier.text)
      ) {
        return true;
      }
    }
    return node.forEachChild(visit) === true;
  };
  return visit(parsed);
}

export async function setupPackageJestFnStatus(
  repoRoot: string,
  specifier: string,
): Promise<"needs" | "no" | "unresolved"> {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("<rootDir>") ||
    specifier.startsWith("node:") ||
    isBuiltin(specifier)
  ) {
    return "no";
  }
  let resolved: string;
  try {
    resolved = createRequire(path.join(repoRoot, "package.json")).resolve(
      specifier,
    );
  } catch {
    return "unresolved";
  }
  if (![".js", ".cjs"].includes(path.extname(resolved))) {
    return "no";
  }
  let source: string;
  try {
    source = await fs.readFile(resolved, "utf8");
  } catch {
    return "no";
  }
  if (containsRelativeModuleLoad(source, resolved)) {
    return "no";
  }
  const jestReferences = source.match(/\bjest\b(?!-)/g) ?? [];
  if (jestReferences.length === 0) {
    return "no";
  }
  const jestFnReferences = source.match(/\bjest\s*\.\s*fn\b/g) ?? [];
  return jestReferences.length === jestFnReferences.length ? "needs" : "no";
}
