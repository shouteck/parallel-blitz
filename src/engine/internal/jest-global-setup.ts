import path from "node:path";
import ts from "typescript";

import { Refusal } from "../../contracts/index.js";
import { normalizeRelativePath, readTextIfExists } from "./fs-utils.js";

export const VITEST_GLOBAL_SETUP_FILE = "vitest.global-setup.mjs";

export interface JestGlobalHooks {
  readonly setup?: string;
  readonly teardown?: string;
}

const HOOK_EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".ts"]);
const INLINE_HOOK_EXTENSIONS = new Set([".js", ".cjs", ".mjs"]);

function refuse(key: string, why: string): never {
  throw new Refusal(
    "unsupported-config",
    `unsupported Jest config key: ${key} (${why})`,
  );
}

function scriptKindFor(file: string): ts.ScriptKind {
  return path.posix.extname(file) === ".ts"
    ? ts.ScriptKind.TS
    : ts.ScriptKind.JS;
}

function zeroParameterFunction(node: ts.Node): boolean {
  return (
    (ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isFunctionDeclaration(node)) &&
    node.parameters.length === 0
  );
}

function exportedFunction(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node)
  );
}

function hasExportAndDefault(node: ts.FunctionDeclaration): boolean {
  const modifiers = ts.getModifiers(node) ?? [];
  return (
    modifiers.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    ) &&
    modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)
  );
}

function moduleExportsLeft(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "module" &&
    node.name.text === "exports"
  );
}

function exportedHookFunction(
  sourceFile: ts.SourceFile,
): "zero" | "parameters" | "missing" {
  let sawParameters = false;
  for (const statement of sourceFile.statements) {
    if (
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression) &&
      statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      moduleExportsLeft(statement.expression.left) &&
      exportedFunction(statement.expression.right)
    ) {
      if (zeroParameterFunction(statement.expression.right)) return "zero";
      sawParameters = true;
      continue;
    }
    if (
      ts.isExportAssignment(statement) &&
      statement.isExportEquals !== true &&
      exportedFunction(statement.expression)
    ) {
      if (zeroParameterFunction(statement.expression)) return "zero";
      sawParameters = true;
      continue;
    }
    if (
      ts.isFunctionDeclaration(statement) &&
      hasExportAndDefault(statement) &&
      exportedFunction(statement)
    ) {
      if (zeroParameterFunction(statement)) return "zero";
      sawParameters = true;
    }
  }
  return sawParameters ? "parameters" : "missing";
}

function resolveHookPath(
  configured: unknown,
  key: string,
  rootDir: string,
): string {
  if (typeof configured !== "string" || configured.length === 0) {
    refuse(key, "value must be a string path to a repo file");
  }
  if (
    configured.startsWith("/") ||
    configured.startsWith("../") ||
    configured === ".."
  ) {
    refuse(key, `not a repo file: ${configured}`);
  }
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
  if (
    relative === "" ||
    relative === ".." ||
    relative.includes("..") ||
    !HOOK_EXTENSIONS.has(path.posix.extname(relative))
  ) {
    refuse(key, `not a repo .js, .cjs, .mjs or .ts file: ${configured}`);
  }
  return relative;
}

async function validateHook(
  repoRoot: string,
  fileSet: ReadonlySet<string>,
  rootDir: string,
  key: string,
  configured: unknown,
): Promise<string> {
  const relative = resolveHookPath(configured, key, rootDir);
  if (!fileSet.has(relative)) {
    refuse(key, `file not found: ${relative}`);
  }
  const source = await readTextIfExists(path.join(repoRoot, relative));
  if (source === null) {
    refuse(key, `file not found: ${relative}`);
  }
  const parsed = ts.createSourceFile(
    relative,
    source,
    ts.ScriptTarget.ESNext,
    true,
    scriptKindFor(relative),
  );
  const exported = exportedHookFunction(parsed);
  if (exported === "parameters") {
    refuse(key, "exported function must not use parameters");
  }
  if (exported !== "zero") {
    refuse(key, "exported function must be module.exports or a default export");
  }
  return relative;
}

export async function validateJestGlobalHooks(
  repoRoot: string,
  fileSet: ReadonlySet<string>,
  raw: Readonly<Record<string, unknown>>,
  rootDir: string,
): Promise<JestGlobalHooks> {
  const hooks: {
    setup?: string;
    teardown?: string;
  } = {};
  if (raw.globalSetup !== undefined) {
    hooks.setup = await validateHook(
      repoRoot,
      fileSet,
      rootDir,
      "globalSetup",
      raw.globalSetup,
    );
  }
  if (raw.globalTeardown !== undefined) {
    hooks.teardown = await validateHook(
      repoRoot,
      fileSet,
      rootDir,
      "globalTeardown",
      raw.globalTeardown,
    );
  }
  if (
    (hooks.setup !== undefined || hooks.teardown !== undefined) &&
    fileSet.has(VITEST_GLOBAL_SETUP_FILE)
  ) {
    throw new Refusal(
      "unsupported-config",
      `${VITEST_GLOBAL_SETUP_FILE} already exists`,
    );
  }
  return hooks;
}

function exportAssignment(sourceFile: ts.SourceFile): {
  statement: ts.Statement;
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;
} | null {
  if (sourceFile.statements.length !== 1) return null;
  const [statement] = sourceFile.statements;
  if (statement === undefined) return null;
  if (
    ts.isExpressionStatement(statement) &&
    ts.isBinaryExpression(statement.expression) &&
    statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    moduleExportsLeft(statement.expression.left) &&
    (ts.isArrowFunction(statement.expression.right) ||
      ts.isFunctionExpression(statement.expression.right))
  ) {
    return { statement, fn: statement.expression.right };
  }
  if (ts.isFunctionDeclaration(statement) && hasExportAndDefault(statement)) {
    return { statement, fn: statement };
  }
  if (
    ts.isExportAssignment(statement) &&
    statement.isExportEquals !== true &&
    (ts.isArrowFunction(statement.expression) ||
      ts.isFunctionExpression(statement.expression))
  ) {
    return { statement, fn: statement.expression };
  }
  return null;
}

function containsModuleLoad(node: ts.Node): boolean {
  let found = false;
  const visit = (current: ts.Node): void => {
    if (found) return;
    if (
      (ts.isCallExpression(current) &&
        ts.isIdentifier(current.expression) &&
        current.expression.text === "require") ||
      (ts.isCallExpression(current) &&
        current.expression.kind === ts.SyntaxKind.ImportKeyword) ||
      (ts.isStringLiteral(current) && /^\.\.?\//u.test(current.text))
    ) {
      found = true;
      return;
    }
    current.forEachChild(visit);
  };
  visit(node);
  return found;
}

function hasTypeScriptOnlySyntax(node: ts.Node): boolean {
  let found = false;
  const visit = (current: ts.Node): void => {
    if (found) return;
    if (
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isInterfaceDeclaration(current) ||
      ts.isTypeAliasDeclaration(current) ||
      ts.isEnumDeclaration(current) ||
      ts.isModuleDeclaration(current) ||
      ts.isImportEqualsDeclaration(current)
    ) {
      found = true;
      return;
    }
    const typed = current as ts.Node & {
      readonly type?: ts.TypeNode;
      readonly typeArguments?: ts.NodeArray<ts.TypeNode>;
      readonly typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration>;
    };
    if (
      typed.type !== undefined ||
      typed.typeArguments !== undefined ||
      typed.typeParameters !== undefined
    ) {
      found = true;
      return;
    }
    current.forEachChild(visit);
  };
  visit(node);
  return found;
}

export function hasInlineGlobalSetupExtension(file: string): boolean {
  return INLINE_HOOK_EXTENSIONS.has(path.posix.extname(file));
}

export function inlineGlobalSetupSource(
  file: string,
  source: string,
): string | null {
  if (!hasInlineGlobalSetupExtension(file)) return null;
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.ESNext,
    true,
    scriptKindFor(file),
  );
  const exported = exportAssignment(parsed);
  if (
    exported === null ||
    containsModuleLoad(exported.fn.body ?? exported.fn) ||
    hasTypeScriptOnlySyntax(parsed)
  ) {
    return null;
  }
  if (
    ts.isExpressionStatement(exported.statement) &&
    ts.isBinaryExpression(exported.statement.expression)
  ) {
    const assignment = exported.statement.expression;
    const replaceStart = assignment.left.getStart(parsed);
    const replaceEnd = assignment.operatorToken.getEnd();
    return `${source.slice(0, replaceStart)}export default${source.slice(replaceEnd)}`;
  }
  return source;
}

export function vitestGlobalSetupFile(hooks: JestGlobalHooks): string {
  const lines: string[] = [];
  if (hooks.setup !== undefined) {
    lines.push(
      `import jestGlobalSetup from ${JSON.stringify(`./${hooks.setup}`)};`,
    );
  }
  if (hooks.teardown !== undefined) {
    lines.push(
      `import jestGlobalTeardown from ${JSON.stringify(`./${hooks.teardown}`)};`,
    );
  }
  lines.push("");
  if (hooks.setup !== undefined) {
    lines.push("export async function setup() { await jestGlobalSetup(); }");
  }
  if (hooks.teardown !== undefined) {
    lines.push(
      "export async function teardown() { await jestGlobalTeardown(); }",
    );
  }
  return `${lines.join("\n")}\n`;
}
