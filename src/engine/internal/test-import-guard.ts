import path from "node:path";
import jscodeshift from "jscodeshift";
import {
  createSourceFile,
  isStringLiteral,
  ScriptKind,
  ScriptTarget,
  type Node,
} from "typescript";
import { normalizeRelativePath, readTextIfExists } from "./fs-utils.js";

const j = jscodeshift.withParser("tsx");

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
const RESOLVE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs",
];
const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/;
const ROOT_BUILD_CONFIG_PATTERN =
  /^(?:webpack|rollup|vite|esbuild|tsup|rspack|karma|web-test-runner|wtr)[\w.-]*\.(?:c|m)?[jt]s$/;

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-confusing-void-expression -- jscodeshift and TypeScript AST nodes are untyped here */
export function moduleReferenceSpecifiers(source: string): string[] {
  try {
    const root = j(source);
    const specifiers: string[] = [];
    const add = (value: unknown) => {
      if (
        typeof value === "string" &&
        (value.startsWith("./") || value.startsWith("../"))
      ) {
        specifiers.push(value);
      }
    };
    root
      .find(j.ImportDeclaration)
      .forEach((path: any) => add(path.node.source?.value));
    root.find(j.ExportNamedDeclaration).forEach((path: any) => {
      add(path.node.source?.value);
    });
    root.find(j.ExportAllDeclaration).forEach((path: any) => {
      add(path.node.source?.value);
    });
    root.find(j.CallExpression).forEach((path: any) => {
      if (
        path.node.callee?.type === "Import" ||
        (path.node.callee?.type === "Identifier" &&
          path.node.callee.name === "require")
      ) {
        add(path.node.arguments?.[0]?.value);
      }
    });
    return specifiers;
  } catch {
    return [];
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-confusing-void-expression */

function extensionTranspositions(relative: string): string[] {
  const extension = path.posix.extname(relative);
  if (![".js", ".jsx", ".mjs", ".cjs"].includes(extension)) {
    return [];
  }
  const stem = relative.slice(0, -extension.length);
  const candidates =
    extension === ".mjs"
      ? [".mts"]
      : extension === ".cjs"
        ? [".cts"]
        : extension === ".jsx"
          ? [".tsx"]
          : [".ts", ".tsx"];
  return candidates.map((candidate) => stem + candidate);
}

export function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const joined = normalizeRelativePath(
    path.posix.join(path.posix.dirname(fromFile), specifier),
  );
  if (joined === "" || joined === ".." || joined.startsWith("../")) {
    return null;
  }
  const candidates = [joined, ...extensionTranspositions(joined)];
  if (!SOURCE_EXTENSIONS.has(path.posix.extname(joined))) {
    for (const extension of RESOLVE_EXTENSIONS) {
      candidates.push(joined + extension);
    }
    for (const extension of RESOLVE_EXTENSIONS) {
      candidates.push(`${joined}/index${extension}`);
    }
  }
  for (const candidate of candidates) {
    const normalized = normalizeRelativePath(candidate);
    if (fileSet.has(normalized)) {
      return normalized;
    }
  }
  return null;
}

function isDeclarationFile(file: string): boolean {
  return DECLARATION_FILE_PATTERN.test(file);
}

function isJestOrVitestConfig(file: string): boolean {
  const basename = path.posix.basename(file);
  return (
    basename.startsWith("jest.config.") || basename.startsWith("vitest.config.")
  );
}

function isGuardedModule(file: string): boolean {
  return (
    SOURCE_EXTENSIONS.has(path.posix.extname(file)) &&
    !isDeclarationFile(file) &&
    !isJestOrVitestConfig(file)
  );
}

function isRootBuildConfig(file: string): boolean {
  return (
    !file.includes("/") &&
    !path.posix.basename(file).startsWith("vitest.config.") &&
    ROOT_BUILD_CONFIG_PATTERN.test(file)
  );
}

function stringLiteralValues(source: string, file: string): string[] {
  const parsed = createSourceFile(
    file,
    source,
    ScriptTarget.ESNext,
    true,
    ScriptKind.TSX,
  );
  const values: string[] = [];
  const visit = (node: Node): void => {
    if (isStringLiteral(node)) {
      values.push(node.text);
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return values;
}

function buildConfigLiteralPath(value: string): string | null {
  if (!value.startsWith("./") && !value.includes("/")) {
    return null;
  }
  return path.posix.normalize(value.replace(/\\/g, "/")).replace(/^\.\//, "");
}

export async function findNonTestImportersOfTests(input: {
  repoRoot: string;
  files: readonly string[];
  tests: ReadonlySet<string>;
  exempt: ReadonlySet<string>;
}): Promise<{ importer: string; test: string } | null> {
  const fileSet = new Set(input.files);
  for (const importer of [...input.files].sort()) {
    if (input.tests.has(importer) || input.exempt.has(importer)) {
      continue;
    }
    const moduleFile = isGuardedModule(importer);
    const buildConfig = isRootBuildConfig(importer);
    if (!moduleFile && !buildConfig) {
      continue;
    }
    const source = await readTextIfExists(path.join(input.repoRoot, importer));
    if (source === null) {
      continue;
    }
    if (moduleFile) {
      for (const specifier of moduleReferenceSpecifiers(source)) {
        const resolved = resolveRelativeImport(importer, specifier, fileSet);
        if (resolved !== null && input.tests.has(resolved)) {
          return { importer, test: resolved };
        }
      }
    }
    if (buildConfig) {
      for (const literal of stringLiteralValues(source, importer)) {
        const normalized = buildConfigLiteralPath(literal);
        if (normalized !== null && input.tests.has(normalized)) {
          return { importer, test: normalized };
        }
      }
    }
  }
  return null;
}
