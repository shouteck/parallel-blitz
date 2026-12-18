import ts from "typescript";
import { canonicalizeTitle, normalizeRepoPath } from "./shared.js";

export interface StaticTestSignature {
  readonly file: string;
  readonly ancestors: readonly string[];
  readonly title: string;
  readonly ordinal: number;
  readonly expects: number;
  readonly matchers: number;
  readonly skip: boolean;
  readonly only: boolean;
}

export interface FileAssertionAggregate {
  readonly expects: number;
  readonly matchers: number;
  readonly skips: number;
  readonly onlys: number;
}

export interface NameBindings {
  readonly testNames: ReadonlySet<string>;
  readonly suiteNames: ReadonlySet<string>;
  readonly expectNames: ReadonlySet<string>;
  readonly hookNames: ReadonlySet<string>;
}

interface CalleeInfo {
  readonly kind: "test" | "suite";
  readonly skip: boolean;
  readonly only: boolean;
}

interface SuiteFrame {
  readonly name: string;
  readonly skip: boolean;
  readonly only: boolean;
}

export function scriptKindFor(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(file)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/i.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

export function importedNames(sourceFile: ts.SourceFile): NameBindings {
  const testNames = new Set(["test", "it", "specify", "xtest", "xit"]);
  const suiteNames = new Set(["describe", "context", "xdescribe"]);
  const expectNames = new Set(["expect"]);
  const hookNames = new Set([
    "beforeAll",
    "beforeEach",
    "afterAll",
    "afterEach",
  ]);
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      (statement.moduleSpecifier.text !== "vitest" &&
        statement.moduleSpecifier.text !== "@jest/globals") ||
      statement.importClause?.namedBindings === undefined ||
      !ts.isNamedImports(statement.importClause.namedBindings)
    ) {
      continue;
    }
    for (const element of statement.importClause.namedBindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      const local = element.name.text;
      if (testNames.has(imported)) testNames.add(local);
      if (suiteNames.has(imported)) suiteNames.add(local);
      if (imported === "expect") expectNames.add(local);
      if (hookNames.has(imported)) hookNames.add(local);
    }
  }
  return { testNames, suiteNames, expectNames, hookNames };
}

function unwrapFactory(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isCallExpression(current)) current = current.expression;
  if (ts.isTaggedTemplateExpression(current)) current = current.tag;
  return current;
}

export function propertyChain(
  expression: ts.Expression,
): { readonly root: string; readonly properties: readonly string[] } | null {
  let current = unwrapFactory(expression);
  const properties: string[] = [];
  while (ts.isPropertyAccessExpression(current)) {
    properties.unshift(current.name.text);
    current = current.expression;
  }
  if (!ts.isIdentifier(current)) return null;
  return { root: current.text, properties };
}

function classifyCall(
  node: ts.CallExpression,
  names: NameBindings,
): CalleeInfo | null {
  const chain = propertyChain(node.expression);
  if (chain === null) return null;
  const prefixedSkipped =
    chain.root === "xtest" ||
    chain.root === "xit" ||
    chain.root === "xdescribe";
  const kind = names.testNames.has(chain.root)
    ? "test"
    : names.suiteNames.has(chain.root)
      ? "suite"
      : null;
  if (kind === null) return null;
  return {
    kind,
    skip: chain.properties.includes("skip") || prefixedSkipped,
    only: chain.properties.includes("only"),
  };
}

function isCallback(
  value: ts.Node,
): value is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(value) || ts.isFunctionExpression(value);
}

function titleText(node: ts.Expression | undefined): string {
  if (node === undefined) return "<missing>";
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  // Dynamic titles cannot be runtime-expanded statically. Their normalized
  // expression text is still a stable static signature when a migration does
  // not rewrite the expression; residual aggregate comparison covers rewrites.
  return node.getText().replace(/\s+/g, " ").trim();
}

function invocationDetails(node: ts.CallExpression): {
  readonly title: string;
  readonly callback: ts.ArrowFunction | ts.FunctionExpression | null;
} {
  return {
    title: titleText(node.arguments[0]),
    callback: node.arguments.find(isCallback) ?? null,
  };
}

function reachesExpectCall(
  expression: ts.Expression,
  expectNames: ReadonlySet<string>,
): boolean {
  let current = expression;
  while (ts.isPropertyAccessExpression(current)) current = current.expression;
  return (
    ts.isCallExpression(current) &&
    ts.isIdentifier(current.expression) &&
    expectNames.has(current.expression.text)
  );
}

function isMatcherCall(
  node: ts.CallExpression,
  expectNames: ReadonlySet<string>,
): boolean {
  if (!ts.isPropertyAccessExpression(node.expression)) return false;
  const matcherName = node.expression.name.text;
  if (
    matcherName === "not" ||
    matcherName === "resolves" ||
    matcherName === "rejects"
  ) {
    return false;
  }
  return reachesExpectCall(node.expression.expression, expectNames);
}

function countAssertions(
  callback: ts.ArrowFunction | ts.FunctionExpression,
  names: NameBindings,
): { readonly expects: number; readonly matchers: number } {
  let expects = 0;
  let matchers = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      // A test declaration nested lexically inside another callback is not part
      // of the outer test's assertions.
      if (classifyCall(node, names) !== null) return;
      if (
        ts.isIdentifier(node.expression) &&
        names.expectNames.has(node.expression.text)
      ) {
        expects += 1;
      }
      if (isMatcherCall(node, names.expectNames)) {
        matchers += 1;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(callback.body);
  return { expects, matchers };
}

/**
 * Statically extract test declarations with the TypeScript parser bundled in
 * parallel-blitz. Counts are lexical source counts in each test callback,
 * including helper functions nested in that callback. `expects` counts direct
 * `expect(...)` invocations; `matchers` counts property calls chained to one
 * (`toBe`, `toEqual`, custom matchers), excluding chain modifiers. `.each` is
 * analyzed as one declaration because cases cannot be expanded without running
 * user code. Aliased named imports from `vitest` and `@jest/globals` are
 * recognized; local shadowing is deliberately outside this static model.
 */
export function staticTestSignatures(
  file: string,
  source: string,
): StaticTestSignature[] {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(file),
  );
  const names = importedNames(sourceFile);
  const rows: Omit<StaticTestSignature, "ordinal">[] = [];

  const visit = (node: ts.Node, suites: readonly SuiteFrame[]): void => {
    if (ts.isCallExpression(node)) {
      const callee = classifyCall(node, names);
      if (callee?.kind === "suite") {
        const details = invocationDetails(node);
        const frame = {
          name: details.title,
          skip: callee.skip,
          only: callee.only,
        };
        if (details.callback !== null) {
          visit(details.callback, [...suites, frame]);
        }
        return;
      }
      if (callee?.kind === "test") {
        const details = invocationDetails(node);
        const counts =
          details.callback === null
            ? { expects: 0, matchers: 0 }
            : countAssertions(details.callback, names);
        rows.push({
          file,
          ancestors: suites.map((suite) => suite.name),
          title: details.title,
          expects: counts.expects,
          matchers: counts.matchers,
          skip: callee.skip || suites.some((suite) => suite.skip),
          only: callee.only || suites.some((suite) => suite.only),
        });
        return;
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, suites);
    });
  };
  visit(sourceFile, []);

  const ordinals = new Map<string, number>();
  return rows.map((row) => {
    const base = JSON.stringify([
      normalizeRepoPath(row.file),
      row.ancestors.map(canonicalizeTitle),
      canonicalizeTitle(row.title),
    ]);
    const ordinal = ordinals.get(base) ?? 0;
    ordinals.set(base, ordinal + 1);
    return { ...row, ordinal };
  });
}

export interface EachTitleEntry {
  readonly kind:
    "test-template" | "test-static" | "describe-template" | "describe-static";
  readonly text: string;
}

const TEST_EACH_CALLER_PATTERN = /^(it|test)(\.\w+)*\.each$/;
const DESCRIBE_EACH_CALLER_PATTERN = /^describe(\.\w+)*\.each$/;
const TEST_PLAIN_CALLER_PATTERN = /^(it|test)(\.\w+)*$/;
const DESCRIBE_PLAIN_CALLER_PATTERN = /^describe(\.\w+)*$/;

/**
 * Collect, in document order, test/describe `.each` title templates and static
 * test/describe titles. TITLE must be a string literal or a no-substitution
 * template; anything else is skipped.
 */
export function eachTitleScan(file: string, source: string): EachTitleEntry[] {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(file),
  );
  const entries: EachTitleEntry[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const title = node.arguments[0];
      if (title !== undefined && ts.isStringLiteralLike(title)) {
        const callee = node.expression;
        const eachCaller =
          (ts.isCallExpression(callee) && callee.expression.getText()) ||
          (ts.isTaggedTemplateExpression(callee) && callee.tag.getText()) ||
          "";
        if (TEST_EACH_CALLER_PATTERN.test(eachCaller)) {
          entries.push({ kind: "test-template", text: title.text });
        } else if (DESCRIBE_EACH_CALLER_PATTERN.test(eachCaller)) {
          entries.push({ kind: "describe-template", text: title.text });
        } else if (TEST_PLAIN_CALLER_PATTERN.test(callee.getText())) {
          entries.push({ kind: "test-static", text: title.text });
        } else if (DESCRIBE_PLAIN_CALLER_PATTERN.test(callee.getText())) {
          entries.push({ kind: "describe-static", text: title.text });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return entries;
}

export function aggregateSignatures(
  rows: readonly StaticTestSignature[],
): FileAssertionAggregate {
  return rows.reduce(
    (acc, row) => ({
      expects: acc.expects + row.expects,
      matchers: acc.matchers + row.matchers,
      skips: acc.skips + (row.skip ? 1 : 0),
      onlys: acc.onlys + (row.only ? 1 : 0),
    }),
    { expects: 0, matchers: 0, skips: 0, onlys: 0 },
  );
}
