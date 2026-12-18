import ts from "typescript";
import {
  importedNames,
  propertyChain,
  scriptKindFor,
  type NameBindings,
} from "./assertions.js";

export interface DetachedAssertionRisk {
  readonly line: number;
  readonly column: number;
}

type InspectableFunction =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration;

interface CollectedFunction {
  readonly key: string;
  readonly scopeKey: string;
  readonly normalizedText: string;
  readonly node: InspectableFunction;
  readonly async: boolean;
}

interface FunctionInfo {
  readonly id: number;
  readonly node: InspectableFunction;
  readonly async: boolean;
  readonly priorAsync: boolean;
  readonly rule4: boolean;
  readonly exported: boolean;
  readonly boundNames: readonly string[];
  readonly parentFunction: number | null;
  uses: readonly UseSite[];
}

interface UseSite {
  readonly kind: "invalid" | "dependent";
  readonly context: number | null;
}

interface FunctionCollection {
  readonly sourceFile: ts.SourceFile;
  readonly functions: readonly CollectedFunction[];
}

function isInspectableFunction(node: ts.Node): node is InspectableFunction {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node)
  );
}

function parentOf(node: ts.Node): ts.Node | undefined {
  return node.parent;
}

function hasAsyncModifier(node: InspectableFunction): boolean {
  return (
    ts
      .getModifiers(node)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ===
    true
  );
}

function isToken(node: ts.Node): boolean {
  return (
    node.kind >= ts.SyntaxKind.FirstToken &&
    node.kind <= ts.SyntaxKind.LastToken
  );
}

function pathKind(node: ts.Node): number {
  return isInspectableFunction(node) ? 10_000 : node.kind;
}

function isTopLevelMockStatement(node: ts.Node): boolean {
  if (
    !ts.isExpressionStatement(node) ||
    !ts.isCallExpression(node.expression)
  ) {
    return false;
  }
  const chain = propertyChain(node.expression.expression);
  const method = chain?.properties[0];
  return (
    chain !== null &&
    chain.properties.length === 1 &&
    (chain.root === "vi" || chain.root === "jest") &&
    (method === "mock" || method === "doMock" || method === "unmock")
  );
}

/**
 * Collect functions keyed by their structural place. Functions of every kind
 * share one terminal kind so an arrow changed to a function expression still
 * has the same place. Tokens do not participate: adding async or await never
 * renumbers a nested function.
 */
function collectFunctions(file: string, source: string): FunctionCollection {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(file),
  );
  const functions: CollectedFunction[] = [];
  const visit = (node: ts.Node, path: string): void => {
    if (isInspectableFunction(node)) {
      functions.push({
        key: path,
        scopeKey: "",
        normalizedText: "",
        node,
        async: hasAsyncModifier(node),
      });
    }
    const ordinals = new Map<number, number>();
    let mockOrdinal = 0;
    ts.forEachChild(node, (child) => {
      if (isToken(child)) return;
      if (ts.isSourceFile(node) && isTopLevelMockStatement(child)) {
        const ordinal = mockOrdinal;
        mockOrdinal += 1;
        visit(child, `${path}/mock:${String(ordinal)}`);
        return;
      }
      const kind = pathKind(child);
      const ordinal = ordinals.get(kind) ?? 0;
      ordinals.set(kind, ordinal + 1);
      visit(child, `${path}/${String(kind)}:${String(ordinal)}`);
    });
  };
  visit(sourceFile, "source");
  return { sourceFile, functions };
}

function isTransparentExpression(
  node: ts.Node,
): node is
  | ts.ParenthesizedExpression
  | ts.AsExpression
  | ts.SatisfiesExpression
  | ts.NonNullExpression
  | ts.TypeAssertion {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  );
}

function climbTransparent(expression: ts.Expression): ts.Expression {
  let current = expression;
  for (;;) {
    const parent = parentOf(current);
    if (
      parent === undefined ||
      !isTransparentExpression(parent) ||
      parent.expression !== current
    ) {
      return current;
    }
    current = parent;
  }
}

function climbInspectable(node: InspectableFunction): ts.Node {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
    return node;
  }
  return climbTransparent(node);
}

function expressionIsDirectlyCalled(
  expression: ts.Expression,
): ts.CallExpression | null {
  const outer = climbTransparent(expression);
  const parent = parentOf(outer);
  if (
    parent !== undefined &&
    ts.isCallExpression(parent) &&
    parent.expression === outer
  ) {
    return parent;
  }
  return null;
}

function hasDoneParameter(node: InspectableFunction): boolean {
  return node.parameters.some(
    (parameter) =>
      ts.isIdentifier(parameter.name) && parameter.name.text === "done",
  );
}

function isGeneratorFunction(node: InspectableFunction): boolean {
  return (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node)) &&
    node.asteriskToken !== undefined
  );
}

function isRuleFourCallback(
  node: InspectableFunction,
  names: NameBindings,
): boolean {
  if (isGeneratorFunction(node) || hasDoneParameter(node)) return false;
  const outer = climbInspectable(node);
  const parent = parentOf(outer);
  if (
    parent === undefined ||
    !ts.isCallExpression(parent) ||
    !parent.arguments.some((argument) => argument === outer)
  ) {
    return false;
  }
  const chain = propertyChain(parent.expression);
  if (chain === null) return false;
  if (
    names.testNames.has(chain.root) ||
    names.suiteNames.has(chain.root) ||
    names.hookNames.has(chain.root)
  ) {
    return true;
  }
  const first = chain.properties[0];
  return (
    ((chain.root === "jest" || chain.root === "vi") &&
      (first === "mock" || first === "doMock")) ||
    (chain.properties.length === 0 &&
      (chain.root === "mock" || chain.root === "doMock"))
  );
}

function bindingNames(node: InspectableFunction): readonly string[] {
  const names = new Set<string>();
  if (
    (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
    node.name !== undefined
  ) {
    names.add(node.name.text);
  }
  const outer = climbInspectable(node);
  const parent = parentOf(outer);
  if (
    parent !== undefined &&
    ts.isVariableDeclaration(parent) &&
    parent.initializer === outer &&
    ts.isIdentifier(parent.name)
  ) {
    names.add(parent.name.text);
  }
  return [...names];
}

function normalizeFunctionText(node: InspectableFunction): string {
  let text = node.getText().replace(/\b(?:jest|vi)\./g, "\u0000.");
  for (;;) {
    const next = text.replace(
      /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)<[^<>{}\n]+>/g,
      "$1",
    );
    if (next === text) break;
    text = next;
  }
  return text.replace(/\s+/g, "");
}

function titleOfCall(node: ts.CallExpression): string {
  const title = node.arguments[0];
  if (title === undefined) return "<missing>";
  if (ts.isStringLiteral(title) || ts.isNoSubstitutionTemplateLiteral(title)) {
    return title.text;
  }
  return title.getText().replace(/\s+/g, " ").trim();
}

function scopeKeyFor(node: InspectableFunction, names: NameBindings): string {
  const parts: string[] = [];
  let current = parentOf(node);
  while (current !== undefined) {
    if (ts.isCallExpression(current)) {
      const chain = propertyChain(current.expression);
      if (
        chain !== null &&
        (names.testNames.has(chain.root) || names.suiteNames.has(chain.root))
      ) {
        parts.push(`${chain.root}:${titleOfCall(current)}`);
      }
    } else if (ts.isMethodDeclaration(current)) {
      parts.push(`method:${current.name.getText()}`);
    } else if (isInspectableFunction(current)) {
      const bound = bindingNames(current)[0];
      if (bound !== undefined) parts.push(`function:${bound}`);
    } else if (
      (ts.isClassDeclaration(current) || ts.isClassExpression(current)) &&
      current.name !== undefined
    ) {
      parts.push(`class:${current.name.text}`);
    }
    current = parentOf(current);
  }
  return parts.length === 0 ? "<module>" : parts.reverse().join("/");
}

function completeCollection(
  collection: FunctionCollection,
  names: NameBindings,
): FunctionCollection {
  return {
    ...collection,
    functions: collection.functions.map((row) => ({
      ...row,
      scopeKey: scopeKeyFor(row.node, names),
      normalizedText: normalizeFunctionText(row.node),
    })),
  };
}

function pairBy(
  before: readonly CollectedFunction[],
  after: readonly CollectedFunction[],
  matchedBefore: Set<CollectedFunction>,
  matchedAfter: Set<CollectedFunction>,
  keyOf: (row: CollectedFunction) => string | null,
  matches: Map<CollectedFunction, CollectedFunction>,
): void {
  for (const afterRow of after) {
    if (matchedAfter.has(afterRow)) continue;
    const key = keyOf(afterRow);
    if (key === null) continue;
    const candidate = before.find(
      (row) => !matchedBefore.has(row) && keyOf(row) === key,
    );
    if (candidate === undefined) continue;
    matches.set(afterRow, candidate);
    matchedAfter.add(afterRow);
    matchedBefore.add(candidate);
  }
}

function matchFunctions(
  before: readonly CollectedFunction[],
  after: readonly CollectedFunction[],
): Map<CollectedFunction, CollectedFunction> {
  const matches = new Map<CollectedFunction, CollectedFunction>();
  const matchedBefore = new Set<CollectedFunction>();
  const matchedAfter = new Set<CollectedFunction>();
  pairBy(
    before,
    after,
    matchedBefore,
    matchedAfter,
    (row) => row.normalizedText,
    matches,
  );
  pairBy(
    before,
    after,
    matchedBefore,
    matchedAfter,
    (row) => {
      const names = bindingNames(row.node);
      return names.length === 0
        ? null
        : `${row.scopeKey}\u0000${names.join("\u0001")}`;
    },
    matches,
  );
  pairBy(before, after, matchedBefore, matchedAfter, (row) => row.key, matches);
  return matches;
}

function containingFunctionId(
  node: ts.Node,
  ids: ReadonlyMap<ts.Node, number>,
): number | null {
  let current = parentOf(node);
  while (current !== undefined) {
    const id = ids.get(current);
    if (id !== undefined) return id;
    current = parentOf(current);
  }
  return null;
}

function modifierList(node: ts.Node): readonly ts.Modifier[] {
  return ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : [];
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return modifierList(node).some((modifier) => modifier.kind === kind);
}

function exportsPropertyLeft(expression: ts.Expression): boolean {
  const text = expression.getText().replace(/\s+/g, "");
  return (
    text === "module.exports" ||
    text.startsWith("module.exports.") ||
    text.startsWith("exports.")
  );
}

function isExportedFunction(
  node: InspectableFunction,
  sourceFile: ts.SourceFile,
  boundNames: readonly string[],
): boolean {
  const outer = climbInspectable(node);
  if (
    hasModifier(node, ts.SyntaxKind.ExportKeyword) ||
    hasModifier(node, ts.SyntaxKind.DefaultKeyword)
  ) {
    return true;
  }
  const parent = parentOf(outer);
  if (parent !== undefined) {
    if (ts.isExportAssignment(parent)) return true;
    if (
      ts.isBinaryExpression(parent) &&
      parent.right === outer &&
      exportsPropertyLeft(parent.left)
    ) {
      return true;
    }
    if (
      ts.isVariableDeclaration(parent) &&
      ts.isVariableDeclarationList(parent.parent) &&
      ts.isVariableStatement(parent.parent.parent) &&
      hasModifier(parent.parent.parent, ts.SyntaxKind.ExportKeyword)
    ) {
      return true;
    }
  }
  if (boundNames.length === 0) return false;
  const wanted = new Set(boundNames);
  let exported = false;
  const scan = (current: ts.Node): void => {
    if (exported) return;
    if (ts.isExportSpecifier(current)) {
      const original = current.propertyName ?? current.name;
      if (wanted.has(original.text)) exported = true;
    } else if (
      ts.isExportAssignment(current) &&
      ts.isIdentifier(current.expression) &&
      wanted.has(current.expression.text)
    ) {
      exported = true;
    } else if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      exportsPropertyLeft(current.left)
    ) {
      const right = current.right;
      if (ts.isIdentifier(right) && wanted.has(right.text)) exported = true;
      if (ts.isObjectLiteralExpression(right)) {
        for (const property of right.properties) {
          if (
            ts.isShorthandPropertyAssignment(property) &&
            wanted.has(property.name.text)
          ) {
            exported = true;
          }
          if (
            ts.isPropertyAssignment(property) &&
            ts.isIdentifier(property.initializer) &&
            wanted.has(property.initializer.text)
          ) {
            exported = true;
          }
        }
      }
    }
    ts.forEachChild(current, scan);
  };
  scan(sourceFile);
  return exported;
}

function isDeclarationOrPropertyName(identifier: ts.Identifier): boolean {
  const parent = parentOf(identifier);
  if (parent === undefined || !("name" in parent)) return false;
  if (parent.name !== identifier) return false;
  return (
    ts.isVariableDeclaration(parent) ||
    ts.isParameter(parent) ||
    ts.isFunctionDeclaration(parent) ||
    ts.isFunctionExpression(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isPropertyAccessExpression(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent)
  );
}

function insideTypeNode(node: ts.Node): boolean {
  let current: ts.Node | undefined = node;
  while (current !== undefined) {
    if (ts.isTypeNode(current)) return true;
    current = parentOf(current);
  }
  return false;
}

function nearestFunctionId(
  node: ts.Node,
  ids: ReadonlyMap<ts.Node, number>,
): number | null {
  let current: ts.Node | undefined = node;
  while (current !== undefined) {
    const id = ids.get(current);
    if (id !== undefined) return id;
    current = parentOf(current);
  }
  return null;
}

function completionContext(
  expression: ts.Expression,
  ids: ReadonlyMap<ts.Node, number>,
): number | null {
  const outer = climbTransparent(expression);
  const parent = parentOf(outer);
  if (parent === undefined) return null;
  if (ts.isAwaitExpression(parent) || ts.isReturnStatement(parent)) {
    return nearestFunctionId(parent, ids);
  }
  if (ts.isArrowFunction(parent) && parent.body === outer) {
    return ids.get(parent) ?? null;
  }
  return null;
}

function useSiteForReference(
  identifier: ts.Identifier,
  ids: ReadonlyMap<ts.Node, number>,
): UseSite {
  const call = expressionIsDirectlyCalled(identifier);
  if (call === null) return { kind: "invalid", context: null };
  const context = completionContext(call, ids);
  return context === null
    ? { kind: "invalid", context: null }
    : { kind: "dependent", context };
}

function expectationChain(
  node: InspectableFunction,
  names: NameBindings,
): ts.CallExpression | null {
  const argument = climbInspectable(node);
  const expectCall = parentOf(argument);
  if (
    expectCall === undefined ||
    !ts.isCallExpression(expectCall) ||
    !expectCall.arguments.some((item) => item === argument) ||
    !ts.isIdentifier(expectCall.expression) ||
    !names.expectNames.has(expectCall.expression.text)
  ) {
    return null;
  }
  const properties: string[] = [];
  let current: ts.Node = expectCall;
  let outermost = expectCall;
  for (;;) {
    const parent = parentOf(current);
    if (parent === undefined) break;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === current
    ) {
      properties.push(parent.name.text);
      current = parent;
      continue;
    }
    if (ts.isCallExpression(parent) && parent.expression === current) {
      current = parent;
      outermost = parent;
      continue;
    }
    break;
  }
  const modifiers = new Set(["not", "rejects", "resolves"]);
  const hasMatcher = properties.some((property) => !modifiers.has(property));
  return hasMatcher &&
    (properties.includes("rejects") || properties.includes("resolves"))
    ? outermost
    : null;
}

function useSiteForSelf(
  node: InspectableFunction,
  names: NameBindings,
  ids: ReadonlyMap<ts.Node, number>,
): UseSite {
  if (!ts.isFunctionDeclaration(node) && !ts.isMethodDeclaration(node)) {
    const call = expressionIsDirectlyCalled(node);
    if (call !== null) {
      const context = completionContext(call, ids);
      return context === null
        ? { kind: "invalid", context: null }
        : { kind: "dependent", context };
    }
    const expectation = expectationChain(node, names);
    if (expectation !== null) {
      const context = completionContext(expectation, ids);
      return context === null
        ? { kind: "invalid", context: null }
        : { kind: "dependent", context };
    }
  }
  return { kind: "invalid", context: null };
}

function depth(
  id: number | null,
  parents: ReadonlyMap<number, number | null>,
): number {
  let result = 0;
  let current = id;
  while (current !== null) {
    result += 1;
    current = parents.get(current) ?? null;
  }
  return result;
}

function scopeVisible(
  scope: number | null,
  context: number | null,
  parents: ReadonlyMap<number, number | null>,
): boolean {
  if (scope === null) return true;
  let current = context;
  while (current !== null) {
    if (current === scope) return true;
    current = parents.get(current) ?? null;
  }
  return false;
}

function resolveReferences(
  sourceFile: ts.SourceFile,
  infos: readonly FunctionInfo[],
  ids: ReadonlyMap<ts.Node, number>,
): ReadonlyMap<number, ts.Identifier[]> {
  const parents = new Map(
    infos.map((info) => [info.id, info.parentFunction] as const),
  );
  const byName = new Map<string, FunctionInfo[]>();
  for (const info of infos) {
    for (const name of info.boundNames) {
      const rows = byName.get(name) ?? [];
      rows.push(info);
      byName.set(name, rows);
    }
  }
  const resolved = new Map<number, ts.Identifier[]>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      !insideTypeNode(node) &&
      !isDeclarationOrPropertyName(node)
    ) {
      const candidates = byName.get(node.text);
      if (candidates !== undefined && candidates.length > 0) {
        const context = nearestFunctionId(node, ids);
        const visible = candidates.filter((candidate) =>
          scopeVisible(candidate.parentFunction, context, parents),
        );
        if (visible.length > 0) {
          visible.sort(
            (left, right) =>
              depth(right.parentFunction, parents) -
              depth(left.parentFunction, parents),
          );
          const target = visible[0];
          if (target !== undefined) {
            const rows = resolved.get(target.id) ?? [];
            rows.push(node);
            resolved.set(target.id, rows);
          }
        }
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child);
    });
  };
  visit(sourceFile);
  return resolved;
}

function buildInfos(
  before: FunctionCollection,
  after: FunctionCollection,
  names: NameBindings,
): readonly FunctionInfo[] {
  const matches = matchFunctions(before.functions, after.functions);
  const ids = new Map<ts.Node, number>();
  after.functions.forEach((row, id) => ids.set(row.node, id));
  const base = after.functions.map((row, id) => {
    const parentFunction = containingFunctionId(row.node, ids);
    const boundNames = bindingNames(row.node);
    return {
      id,
      node: row.node,
      async: row.async,
      priorAsync: matches.get(row)?.async === true,
      rule4: isRuleFourCallback(row.node, names),
      exported: isExportedFunction(row.node, after.sourceFile, boundNames),
      boundNames,
      parentFunction,
      uses: [],
    } satisfies FunctionInfo;
  });
  const references = resolveReferences(after.sourceFile, base, ids);
  return base.map((info) => {
    const rows = references.get(info.id) ?? [];
    const uses: UseSite[] =
      info.boundNames.length === 0
        ? [useSiteForSelf(info.node, names, ids)]
        : rows.length === 0
          ? [{ kind: "invalid", context: null }]
          : rows.map((reference) => useSiteForReference(reference, ids));
    return { ...info, uses };
  });
}

function safeFunctions(infos: readonly FunctionInfo[]): ReadonlySet<number> {
  const safe = new Set<number>();
  for (const info of infos) {
    if (info.rule4 || info.priorAsync) safe.add(info.id);
  }
  for (;;) {
    let changed = false;
    for (const info of infos) {
      if (safe.has(info.id)) continue;
      const proven =
        info.uses.length > 0 &&
        info.uses.every(
          (use) =>
            use.kind === "dependent" &&
            use.context !== null &&
            safe.has(use.context),
        );
      if (proven) {
        safe.add(info.id);
        changed = true;
      }
    }
    if (!changed) return safe;
  }
}

/**
 * Return positions in AFTER of functions whose new async modifier can detach
 * assertions. Functions are matched one to one by normalized text, then by
 * bound name in the same scope, then by structural place. A non-callback is
 * safe only when every reference is completed in a context that is itself
 * safe; cycles never prove safety. Exports are always risks because their
 * callers can be outside this file.
 */
export function detachedAssertionRisks(
  file: string,
  beforeSource: string,
  afterSource: string,
): DetachedAssertionRisk[] {
  const beforeNames = importedNames(
    ts.createSourceFile(
      file,
      beforeSource,
      ts.ScriptTarget.ES2022,
      true,
      scriptKindFor(file),
    ),
  );
  const before = completeCollection(
    collectFunctions(file, beforeSource),
    beforeNames,
  );
  const afterRaw = collectFunctions(file, afterSource);
  const afterNames = importedNames(afterRaw.sourceFile);
  const after = completeCollection(afterRaw, afterNames);
  const infos = buildInfos(before, after, afterNames);
  const safe = safeFunctions(infos);
  const risks: DetachedAssertionRisk[] = [];
  for (const info of infos) {
    if (!info.async || info.priorAsync) continue;
    if (!info.exported && safe.has(info.id)) continue;
    const position = ts.getLineAndCharacterOfPosition(
      after.sourceFile,
      info.node.getStart(after.sourceFile),
    );
    risks.push({ line: position.line + 1, column: position.character + 1 });
  }
  return risks;
}

interface FloatingHelperDeclarations {
  readonly local: ReadonlySet<string>;
  readonly exported: ReadonlySet<string>;
}

function unwrapFloatingParentheses(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isParenthesizedExpression(current)) current = current.expression;
  return current;
}

function containsFloatingExpectCall(node: ts.Node): boolean {
  let found = false;
  const visit = (current: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(current) &&
      ts.isIdentifier(current.expression) &&
      current.expression.text === "expect"
    ) {
      found = true;
      return;
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

function isAsyncExpectFunctionExpression(expression: ts.Expression): boolean {
  const unwrapped = unwrapFloatingParentheses(expression);
  return (
    (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) &&
    hasAsyncModifier(unwrapped) &&
    containsFloatingExpectCall(unwrapped.body)
  );
}

function collectFloatingHelpers(
  sourceFile: ts.SourceFile,
): FloatingHelperDeclarations {
  const local = new Set<string>();
  const exported = new Set<string>();
  const exportSpecifiers: ts.ExportSpecifier[] = [];
  for (const statement of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name !== undefined &&
      statement.body !== undefined &&
      hasAsyncModifier(statement) &&
      containsFloatingExpectCall(statement.body)
    ) {
      local.add(statement.name.text);
      if (
        hasModifier(statement, ts.SyntaxKind.ExportKeyword) &&
        !hasModifier(statement, ts.SyntaxKind.DefaultKeyword)
      ) {
        exported.add(statement.name.text);
      }
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      const directExport =
        hasModifier(statement, ts.SyntaxKind.ExportKeyword) &&
        !hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
      for (const declaration of statement.declarationList.declarations) {
        if (
          !ts.isIdentifier(declaration.name) ||
          declaration.initializer === undefined ||
          !isAsyncExpectFunctionExpression(declaration.initializer)
        ) {
          continue;
        }
        local.add(declaration.name.text);
        if (directExport) exported.add(declaration.name.text);
      }
      continue;
    }
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier === undefined &&
      !statement.isTypeOnly &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
    ) {
      exportSpecifiers.push(...statement.exportClause.elements);
    }
  }
  for (const specifier of exportSpecifiers) {
    if (specifier.isTypeOnly) continue;
    const localName = (specifier.propertyName ?? specifier.name).text;
    if (local.has(localName)) exported.add(specifier.name.text);
  }
  return { local, exported };
}

function collectFloatingImports(
  sourceFile: ts.SourceFile,
): ReadonlyMap<
  string,
  { readonly imported: string; readonly specifier: string }
> {
  const imports = new Map<
    string,
    { readonly imported: string; readonly specifier: string }
  >();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
    ) {
      continue;
    }
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
    const named = statement.importClause?.namedBindings;
    if (named === undefined || !ts.isNamedImports(named)) continue;
    for (const element of named.elements) {
      if (element.isTypeOnly) continue;
      imports.set(element.name.text, {
        imported: (element.propertyName ?? element.name).text,
        specifier,
      });
    }
  }
  return imports;
}

const FLOATING_SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
];

function floatingSpecifierCandidates(specifier: string): readonly string[] {
  if (
    FLOATING_SOURCE_EXTENSIONS.some((extension) =>
      specifier.endsWith(extension),
    )
  ) {
    return [specifier];
  }
  return [
    ...FLOATING_SOURCE_EXTENSIONS.map(
      (extension) => `${specifier}${extension}`,
    ),
    `${specifier}/index.ts`,
    `${specifier}/index.js`,
  ];
}

function isNestedFloatingFunctionBoundary(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

/**
 * Return the 1-based lines of bare calls in test callbacks whose target is an
 * async helper containing assertions. One relative import level is resolved;
 * re-exports and nested helper chains are deliberately outside this rule.
 */
export function floatingAssertionCalls(
  file: string,
  beforeSource: string,
  readRelative: (spec: string) => string | null,
): number[] {
  const sourceFile = ts.createSourceFile(
    file,
    beforeSource,
    ts.ScriptTarget.ES2022,
    true,
    scriptKindFor(file),
  );
  const names = importedNames(sourceFile);
  const localHelpers = collectFloatingHelpers(sourceFile);
  const imports = collectFloatingImports(sourceFile);
  const helperCache = new Map<string, FloatingHelperDeclarations | null>();
  const loadHelpers = (
    specifier: string,
  ): FloatingHelperDeclarations | null => {
    const cached = helperCache.get(specifier);
    if (cached !== undefined) return cached;
    const source = readRelative(specifier);
    if (source === null) {
      helperCache.set(specifier, null);
      return null;
    }
    const helpers = collectFloatingHelpers(
      ts.createSourceFile(
        specifier,
        source,
        ts.ScriptTarget.ES2022,
        true,
        scriptKindFor(specifier),
      ),
    );
    helperCache.set(specifier, helpers);
    return helpers;
  };
  const resolvesHelper = (name: string): boolean => {
    if (localHelpers.local.has(name)) return true;
    const binding = imports.get(name);
    if (binding === undefined) return false;
    for (const candidate of floatingSpecifierCandidates(binding.specifier)) {
      const helpers = loadHelpers(candidate);
      if (helpers === null) continue;
      return helpers.exported.has(binding.imported);
    }
    return false;
  };
  const lines = new Set<number>();
  const scanCallback = (
    callback: ts.ArrowFunction | ts.FunctionExpression,
  ): void => {
    const scan = (node: ts.Node): void => {
      if (ts.isExpressionStatement(node)) {
        const expression = unwrapFloatingParentheses(node.expression);
        if (
          ts.isCallExpression(expression) &&
          ts.isIdentifier(expression.expression) &&
          resolvesHelper(expression.expression.text)
        ) {
          lines.add(
            ts.getLineAndCharacterOfPosition(
              sourceFile,
              node.getStart(sourceFile),
            ).line + 1,
          );
        }
      }
      ts.forEachChild(node, (child) => {
        if (!isNestedFloatingFunctionBoundary(child)) scan(child);
      });
    };
    scan(callback.body);
  };
  const visitTests = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const chain = propertyChain(node.expression);
      if (chain !== null && names.testNames.has(chain.root)) {
        const callback = node.arguments.find(
          (argument): argument is ts.ArrowFunction | ts.FunctionExpression =>
            ts.isArrowFunction(argument) || ts.isFunctionExpression(argument),
        );
        if (callback !== undefined) scanCallback(callback);
      }
    }
    ts.forEachChild(node, visitTests);
  };
  visitTests(sourceFile);
  return [...lines].sort((left, right) => left - right);
}
