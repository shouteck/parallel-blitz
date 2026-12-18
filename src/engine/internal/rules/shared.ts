/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import { builtinModules, isBuiltin } from "node:module";
import jscodeshift from "jscodeshift";
import type * as core from "jscodeshift";
import type { ModuleSpecifierResolver } from "../module-specifier-resolution.js";

export const j = jscodeshift.withParser("tsx");

export interface TransformOptions {
  readonly sortImports?: boolean;
  readonly explicitAnyAllowed?: boolean;
  readonly defaultExportMockTargets?: ReadonlySet<string>;
  readonly defaultImportedBuiltins?: ReadonlySet<string>;
  readonly defaultImportedMockTargets?: ReadonlySet<string>;
  readonly defaultImportedPackages?: ReadonlySet<string>;
  readonly builtinSpecifiers?: ReadonlyMap<string, ReadonlySet<string>>;
  readonly typescriptVersion?: string | null;
  readonly setupFile?: boolean;
  readonly jestMockExtendedDeclared?: boolean;
  readonly resolveModuleSpecifier?: ModuleSpecifierResolver;
  /**
   * Governance instrumentation (scripts/governance). Called once per AST rule
   * with whether that rule changed the tree, the blocked list or the context.
   * Output is identical with or without it; it only observes.
   */
  readonly ruleTrace?: (event: RuleTraceEvent) => void;
  /**
   * Governance ablation: AST rules named here are skipped. Only for measuring
   * a rule's marginal effect; never set by the runner.
   */
  readonly disabledRules?: ReadonlySet<string>;
  /**
   * Governance order testing: run the AST rules in this order instead of the
   * pipeline order. Rules not listed keep their pipeline order after the
   * listed ones. Only for measuring order dependence; never set by the runner.
   */
  readonly ruleOrder?: readonly string[];
  /**
   * Opt-in community rules (see docs/governance/rule-admission.md, section 5).
   * They run after the core rewrites, before unsupported patterns are reported
   * and imports are assembled. Each is traced and ablated like a core rule.
   */
  readonly communityRules?: readonly CommunityRule[];
}

/** A community rule: an AST rewrite that is not part of the certified core. */
export interface CommunityRule {
  readonly id: string;
  readonly transform: (
    root: core.Collection,
    api: { readonly j: core.JSCodeshift; readonly filePath: string },
  ) => void;
}

export interface RuleTraceEvent {
  readonly rule: string;
  readonly changed: boolean;
}

export interface TransformContext {
  readonly filePath: string;
  readonly blocked: string[];
  readonly partialSpreadTrailingComments: {
    type: string;
    value: string;
  }[];
  readonly crossModuleImportActuals: { name: string }[];
  readonly topLevelRequireMockImportNames: string[];
  readonly sourceHasModuleMocking: boolean;
  readonly explicitAnyAllowed: boolean;
  typedIsolateHelperImportActuals: boolean;
  mergedVitestTypeImport: boolean;
  pattern: boolean;
  eachPrettyTitleRewrites: number;
  jestWordMentions: number;
  readonly jestMockExtendedQuotes: string[];
  readonly hookMockReturnBlocks: {
    marker: string;
    baseIndent: string;
    childIndent: string;
    line: number;
  }[];
  readonly resolveModuleSpecifier?: ModuleSpecifierResolver;
}

export const TYPE_MAP: Readonly<Record<string, string>> = {
  Mock: "Mock",
  Mocked: "Mocked",
  MockedClass: "MockedClass",
  MockedFunction: "MockedFunction",
  MockedObject: "MockedObject",
  SpyInstance: "MockInstance",
  SpiedFunction: "MockInstance",
};

export const CONSTRUCTOR_FUNCTION_SENTINEL =
  "__parallelBlitzConstructorSentinel";

export function literal(value: string): any {
  return j.literal(value);
}

export function identifier(name: string): any {
  return j.identifier(name);
}

export function transferComments(from: any, to: any): void {
  const comments = from?.comments;
  if (!Array.isArray(comments) || comments.length === 0) return;
  to.comments = [...(to.comments ?? []), ...comments];
}

export function cloneAst(value: any, keepComments: boolean): any {
  if (Array.isArray(value)) {
    return value.map((entry) => cloneAst(entry, keepComments));
  }
  if (value !== null && typeof value === "object") {
    const clone: Record<string, any> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (["loc", "range", "start", "end"].includes(key)) continue;
      if (!keepComments && key === "comments") continue;
      clone[key] = cloneAst(entry, keepComments);
    }
    return clone;
  }
  return value;
}

export function member(object: string, property: string): any {
  return j.memberExpression(identifier(object), identifier(property));
}

export function isIdentifier(node: any, name?: string): boolean {
  return (
    node?.type === "Identifier" && (name === undefined || node.name === name)
  );
}

export function isMember(
  node: any,
  objectName?: string,
  propertyName?: string,
): boolean {
  return (
    node?.type === "MemberExpression" &&
    (objectName === undefined || isIdentifier(node.object, objectName)) &&
    (propertyName === undefined || isIdentifier(node.property, propertyName)) &&
    node.computed !== true
  );
}

export function isGlobalJest(path: any): boolean {
  return path.scope?.lookup("jest") == null;
}

export function canonicalBuiltin(specifier: string): string {
  return specifier.replace(/^node:/, "");
}

export function isBuiltinSpecifier(specifier: string): boolean {
  const bare = canonicalBuiltin(specifier);
  return (
    isBuiltin(specifier) || isBuiltin(bare) || builtinModules.includes(bare)
  );
}

export function isModuleMockingCall(node: any): boolean {
  const callee = node?.callee;
  return (
    node?.type === "CallExpression" &&
    callee?.type === "MemberExpression" &&
    ["jest", "vi"].includes(callee.object?.name) &&
    [
      "mock",
      "doMock",
      "unstable_mockModule",
      "requireActual",
      "requireMock",
      "importActual",
      "importMock",
    ].includes(callee.property?.name)
  );
}

export function tsTypeAnnotation(typeAnnotation: any): any {
  return {
    type: "TSTypeAnnotation",
    typeAnnotation,
  };
}

export function casePreservingVitest(word: string): string | null {
  if (word === "jest") return "vitest";
  if (word === "Jest") return "Vitest";
  if (word === "JEST") return "VITEST";
  return null;
}

export function jestWordBoundary(char: string | undefined): boolean {
  return char === undefined || !/[A-Za-z0-9_$@./-]/.test(char);
}

export function scanJestWordMentionIndexes(text: string): readonly number[] {
  const indexes: number[] = [];
  let inBackticks = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (char === "`") inBackticks = !inBackticks;
    const word = text.slice(index, index + 4);
    if (
      !inBackticks &&
      word.toLowerCase() === "jest" &&
      jestWordBoundary(text[index - 1]) &&
      jestWordBoundary(text[index + 4]) &&
      casePreservingVitest(word) !== null
    ) {
      indexes.push(index);
      index += 3;
    }
  }
  return indexes;
}

export function stringLiteralValue(node: any): string | null {
  return node !== null &&
    node !== undefined &&
    ["Literal", "StringLiteral"].includes(node.type) &&
    typeof node.value === "string"
    ? node.value
    : null;
}

function mockCallsFindFunctionLike(node: any): boolean {
  return [
    "ArrowFunctionExpression",
    "FunctionExpression",
    "FunctionDeclaration",
    "ObjectMethod",
    "ClassMethod",
    "ClassPrivateMethod",
  ].includes(node?.type);
}

export function mockCallsFindPatternDeclaresName(
  pattern: any,
  name: string,
): boolean {
  if (pattern == null) return false;
  if (isIdentifier(pattern, name)) return true;
  if (pattern.type === "ObjectPattern") {
    return (pattern.properties ?? []).some((property: any) =>
      mockCallsFindPatternDeclaresName(
        property?.type === "RestElement"
          ? property.argument
          : (property?.value ?? property?.argument),
        name,
      ),
    );
  }
  if (pattern.type === "ArrayPattern") {
    return (pattern.elements ?? []).some((element: any) =>
      mockCallsFindPatternDeclaresName(element, name),
    );
  }
  if (pattern.type === "RestElement") {
    return mockCallsFindPatternDeclaresName(pattern.argument, name);
  }
  if (pattern.type === "AssignmentPattern") {
    return mockCallsFindPatternDeclaresName(pattern.left, name);
  }
  if (pattern.type === "TSParameterProperty") {
    return mockCallsFindPatternDeclaresName(pattern.parameter, name);
  }
  return false;
}

function mockCallsFindVariableDeclarationDeclaresName(
  node: any,
  name: string,
): boolean {
  return (
    node?.type === "VariableDeclaration" &&
    (node.declarations ?? []).some((declaration: any) =>
      mockCallsFindPatternDeclaresName(declaration?.id, name),
    )
  );
}

function mockCallsFindLexicalStatementDeclaresName(
  statement: any,
  name: string,
): boolean {
  if (
    mockCallsFindVariableDeclarationDeclaresName(statement, name) &&
    statement.kind !== "var"
  ) {
    return true;
  }
  return (
    ["FunctionDeclaration", "ClassDeclaration"].includes(statement?.type) &&
    statement.id?.type === "Identifier" &&
    statement.id.name === name
  );
}

export function mockCallsFindScopeIntroducesName(
  node: any,
  name: string,
): boolean {
  if (mockCallsFindFunctionLike(node)) {
    return (
      (node.params ?? []).some((param: any) =>
        mockCallsFindPatternDeclaresName(param, name),
      ) ||
      (node.type === "FunctionExpression" &&
        node.id?.type === "Identifier" &&
        node.id.name === name)
    );
  }
  if (node?.type === "ClassExpression" || node?.type === "ClassDeclaration") {
    return node.id?.type === "Identifier" && node.id.name === name;
  }
  if (node?.type === "BlockStatement" || node?.type === "StaticBlock") {
    return (node.body ?? []).some((statement: any) =>
      mockCallsFindLexicalStatementDeclaresName(statement, name),
    );
  }
  if (
    ["ForStatement", "ForInStatement", "ForOfStatement"].includes(node?.type)
  ) {
    const declaration = node.type === "ForStatement" ? node.init : node.left;
    return (
      declaration?.type === "VariableDeclaration" &&
      declaration.kind !== "var" &&
      mockCallsFindVariableDeclarationDeclaresName(declaration, name)
    );
  }
  if (node?.type === "CatchClause") {
    return mockCallsFindPatternDeclaresName(node.param, name);
  }
  if (node?.type === "SwitchStatement") {
    return (node.cases ?? []).some((switchCase: any) =>
      (switchCase.consequent ?? []).some((statement: any) =>
        mockCallsFindLexicalStatementDeclaresName(statement, name),
      ),
    );
  }
  return false;
}

export function mockCallsFindIdentifierIsReference(path: any): boolean {
  const node = path.node;
  const parent = path.parent?.node;
  if (parent == null) return false;
  if (
    typeof parent.type === "string" &&
    parent.type.startsWith("TS") &&
    ![
      "TSAsExpression",
      "TSNonNullExpression",
      "TSSatisfiesExpression",
      "TSTypeAssertion",
    ].includes(parent.type)
  ) {
    return false;
  }
  if (
    ["MemberExpression", "OptionalMemberExpression"].includes(parent.type) &&
    parent.property === node &&
    parent.computed !== true
  ) {
    return false;
  }
  if (["ObjectProperty", "Property"].includes(parent.type)) {
    return parent.value === node || parent.computed === true;
  }
  if (
    [
      "ObjectMethod",
      "ClassMethod",
      "ClassPrivateMethod",
      "ClassProperty",
      "PropertyDefinition",
      "MethodDefinition",
    ].includes(parent.type)
  ) {
    return parent.key !== node || parent.computed === true;
  }
  if (parent.type === "VariableDeclarator") return parent.init === node;
  if (mockCallsFindFunctionLike(parent)) {
    return (
      parent.body === node &&
      !((parent.params ?? []) as any[]).includes(node) &&
      parent.id !== node
    );
  }
  if (["ClassDeclaration", "ClassExpression"].includes(parent.type)) {
    return parent.id !== node;
  }
  if (
    [
      "ImportSpecifier",
      "ImportDefaultSpecifier",
      "ImportNamespaceSpecifier",
      "ExportSpecifier",
      "LabeledStatement",
      "BreakStatement",
      "ContinueStatement",
    ].includes(parent.type)
  ) {
    return false;
  }
  if (["ArrayPattern", "ObjectPattern", "RestElement"].includes(parent.type)) {
    return false;
  }
  if (parent.type === "AssignmentPattern") return parent.right === node;
  return true;
}

export function requireActualSpecifier(node: any): string | null {
  if (
    node?.type !== "CallExpression" ||
    !(
      isMember(node.callee, "jest", "requireActual") ||
      isMember(node.callee, "vi", "requireActual")
    ) ||
    node.arguments?.length !== 1
  ) {
    return null;
  }
  const argument = node.arguments[0];
  return ["Literal", "StringLiteral"].includes(argument?.type) &&
    typeof argument.value === "string"
    ? argument.value
    : null;
}

export function importTypeQuery(specifier: string): any {
  return {
    type: "TSTypeQuery",
    exprName: {
      type: "TSImportType",
      argument: literal(specifier),
    },
  } as any;
}

export function callTypeParameters(node: any): any[] | null {
  const params = node.typeParameters?.params ?? node.typeArguments?.params;
  return Array.isArray(params) ? params : null;
}

function importActualTypeParameters(
  specifier: string,
  sourceTypes: any[] | null,
  typed: boolean,
  allowAnyForUntyped: boolean,
): any {
  if (!typed) return null;
  const type =
    sourceTypes?.[0] ??
    (allowAnyForUntyped
      ? { type: "TSAnyKeyword" }
      : importTypeQuery(specifier));
  return {
    type: "TSTypeParameterInstantiation",
    params: [cloneAst(type, true)],
  };
}

export function importActualCallFor(
  specifier: string,
  sameModule: boolean,
  sourceTypes: any[] | null,
  typed: boolean,
  explicitAnyAllowed = false,
): any {
  const typeParameters = importActualTypeParameters(
    specifier,
    sourceTypes,
    typed,
    explicitAnyAllowed && !sameModule,
  );
  return {
    type: "CallExpression",
    callee: sameModule
      ? identifier("importOriginal")
      : member("vi", "importActual"),
    ...(typeParameters === null ? {} : { typeParameters }),
    arguments: sameModule ? [] : [literal(specifier)],
  } as any;
}

export function nearestFunctionAncestor(path: any): any {
  for (let current = path.parent; current != null; current = current.parent) {
    if (isFunctionLikeNode(current.node)) return current;
  }
  return null;
}

export function refuseOnce(ctx: TransformContext, reason: string): void {
  if (!ctx.blocked.includes(reason)) ctx.blocked.push(reason);
}

export function isFunctionLikeNode(node: any): boolean {
  return [
    "ArrowFunctionExpression",
    "FunctionExpression",
    "FunctionDeclaration",
    "ObjectMethod",
    "ClassMethod",
    "ClassPrivateMethod",
  ].includes(node?.type);
}

export function isTypeScriptTransformFile(filePath: string): boolean {
  return [".ts", ".tsx", ".mts", ".cts"].includes(
    /\.[^.]*$/.exec(filePath)?.[0] ?? "",
  );
}

export function nearestEnclosingFunction(path: any): any {
  let current = path.parent;
  while (current != null) {
    if (
      [
        "ArrowFunctionExpression",
        "FunctionExpression",
        "FunctionDeclaration",
        "ObjectMethod",
        "ClassMethod",
        "ClassPrivateMethod",
      ].includes(current.node?.type)
    ) {
      return current;
    }
    current = current.parent;
  }
  return null;
}

export function requireCallbackInfo(fn: any): {
  kind: "plain" | "each" | "mock" | null;
  baseName: string | null;
} {
  const call = fn.parent?.node;
  if (call?.type !== "CallExpression" || !call.arguments.includes(fn.node)) {
    return { kind: null, baseName: null };
  }
  let callee = call.callee;
  let each = false;
  if (callee?.type === "TaggedTemplateExpression") {
    each =
      callee.tag?.type === "MemberExpression" &&
      callee.tag.property?.name === "each";
    callee = callee.tag;
  } else if (callee?.type === "CallExpression") {
    each =
      callee.callee?.type === "MemberExpression" &&
      callee.callee.property?.name === "each";
    callee = callee.callee;
  }
  if (
    callee?.type === "MemberExpression" &&
    ["mock", "doMock"].includes(callee.property?.name) &&
    ["jest", "vi"].includes(callee.object?.name)
  ) {
    return { kind: "mock", baseName: null };
  }
  let base = callee;
  while (base?.type === "MemberExpression") base = base.object;
  const baseName = base?.type === "Identifier" ? base.name : null;
  if (
    [
      "test",
      "it",
      "describe",
      "beforeAll",
      "beforeEach",
      "afterAll",
      "afterEach",
    ].includes(baseName ?? "")
  ) {
    return { kind: each ? "each" : "plain", baseName };
  }
  return { kind: null, baseName: null };
}

export function staticStringLiteral(node: any): string | null {
  return ["Literal", "StringLiteral"].includes(node?.type) &&
    typeof node.value === "string"
    ? node.value
    : null;
}

export function memberPropertyName(node: any): string | null {
  if (node?.type !== "MemberExpression") return null;
  if (node.computed !== true && node.property?.type === "Identifier") {
    return node.property.name;
  }
  if (node.computed === true) return staticStringLiteral(node.property);
  return null;
}

export const DOMOCK_ORIGINAL_MARKER = " __parallelBlitzDoMockOriginal";
