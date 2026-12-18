/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import {
  cloneAst,
  identifier,
  isGlobalJest,
  isIdentifier,
  isMember,
  isTypeScriptTransformFile,
  j,
  literal,
  member,
  mockCallsFindIdentifierIsReference,
  mockCallsFindScopeIntroducesName,
  stringLiteralValue,
  transferComments,
  type TransformContext,
  tsTypeAnnotation,
  TYPE_MAP,
} from "./shared.js";

const UNSUPPORTED_JEST_APIS = new Set([
  "requireActual",
  "requireMock",
  "isolateModules",
  "isolateModulesAsync",
  "createMockFromModule",
  "genMockFromModule",
]);

function cloneWithoutComments(value: any): any {
  return cloneAst(value, false);
}

function mockProcedureType(returnType: any, argsType?: any): any {
  return {
    type: "TSFunctionType",
    parameters: [
      {
        type: "RestElement",
        argument: identifier("args"),
        typeAnnotation: tsTypeAnnotation(
          argsType ?? {
            type: "TSArrayType",
            elementType: { type: "TSAnyKeyword" },
          },
        ),
      },
    ],
    typeAnnotation: tsTypeAnnotation(returnType),
  };
}

function rewriteMockTypeParameters(
  typeReference: any,
  jestFromGlobals: boolean,
): void {
  const typeParameters = typeReference.typeParameters;
  const params = typeParameters?.params;
  if (!Array.isArray(params)) {
    return;
  }
  // @jest/globals types jest.Mock<T> with jest-mock's Mock<T extends FunctionLike>:
  // its single argument is already the function type, as in Vitest's Mock<T>.
  if (jestFromGlobals && params.length === 1) {
    return;
  }
  if (params.length === 1 && params[0]?.type !== "TSFunctionType") {
    typeParameters.params = [mockProcedureType(params[0])];
    return;
  }
  if (params.length === 2) {
    typeParameters.params = [mockProcedureType(params[0], params[1])];
  }
}

function isAnyArrayType(node: any): boolean {
  return (
    node?.type === "TSArrayType" && node.elementType?.type === "TSAnyKeyword"
  );
}

function rewriteJestFnCallTypeParameters(call: any): void {
  const typeParameters = call.typeParameters ?? call.typeArguments;
  const params = typeParameters?.params;
  if (!Array.isArray(params)) {
    return;
  }
  const dropTypeParameters =
    (params.length === 1 && params[0]?.type === "TSAnyKeyword") ||
    (params.length === 2 &&
      params[0]?.type === "TSAnyKeyword" &&
      (params[1]?.type === "TSAnyKeyword" || isAnyArrayType(params[1])));
  if (dropTypeParameters) {
    delete call.typeParameters;
    delete call.typeArguments;
    return;
  }
  if (params.length === 2) {
    typeParameters.params = [mockProcedureType(params[0], params[1])];
  }
}

const MOCK_EXTENDED_EXPORTS = new Set([
  "mock",
  "mockDeep",
  "mockFn",
  "mockClear",
  "mockReset",
  "stub",
  "calledWithFn",
  "MockProxy",
  "DeepMockProxy",
  "CalledWithMock",
  "GlobalConfig",
  "any",
  "anyBoolean",
  "anyNumber",
  "anyString",
  "anyFunction",
  "anySymbol",
  "anyObject",
  "anyArray",
  "anyMap",
  "anySet",
  "isA",
  "arrayIncludes",
  "setHas",
  "mapHas",
  "objectContainsKey",
  "objectContainsValue",
  "notNull",
  "notUndefined",
  "notEmpty",
  "captor",
  "matches",
  "Matcher",
  "MatcherCreator",
]);

function mockExtendedSpecifierKind(value: unknown): "exact" | "deep" | null {
  if (value === "jest-mock-extended") return "exact";
  if (typeof value === "string" && value.startsWith("jest-mock-extended/")) {
    return "deep";
  }
  return null;
}

function mockExtendedModuleCallKind(node: any): "exact" | "deep" | null {
  if (node?.type !== "CallExpression") return null;
  const callee = node.callee;
  const first = stringLiteralValue(node.arguments?.[0]);
  if (first === null) return null;
  const moduleForm =
    isIdentifier(callee, "require") ||
    callee?.type === "Import" ||
    (callee?.type === "MemberExpression" &&
      isIdentifier(callee.object) &&
      ["jest", "vi"].includes(callee.object.name) &&
      isIdentifier(callee.property, "mock"));
  if (!moduleForm) return null;
  return mockExtendedSpecifierKind(first);
}

function mockExtendedImportSupported(node: any): boolean {
  return (node.specifiers ?? []).every((specifier: any) => {
    if (specifier.type !== "ImportSpecifier") return false;
    if (!isIdentifier(specifier.imported)) return false;
    return (
      specifier.imported.name === "JestMockExtended" ||
      MOCK_EXTENDED_EXPORTS.has(specifier.imported.name)
    );
  });
}

function identifierReferenceCanRename(path: any): boolean {
  const parent = path.parent?.node;
  if (parent === undefined || parent === null) return true;
  if (
    ["MemberExpression", "OptionalMemberExpression"].includes(parent.type) &&
    parent.property === path.node &&
    parent.computed !== true
  ) {
    return false;
  }
  if (
    ["Property", "ObjectProperty"].includes(parent.type) &&
    parent.key === path.node &&
    parent.computed !== true &&
    parent.shorthand !== true
  ) {
    return false;
  }
  if (
    [
      "ImportSpecifier",
      "ImportDefaultSpecifier",
      "ImportNamespaceSpecifier",
    ].includes(parent.type)
  ) {
    return false;
  }
  if (
    ["ExportSpecifier"].includes(parent.type) &&
    parent.exported === path.node
  ) {
    return false;
  }
  if (parent.type === "TSQualifiedName" && parent.right === path.node) {
    return false;
  }
  return true;
}

function rewriteJestMockExtendedReferences(root: core.Collection): void {
  root.find(j.Identifier).forEach((path: any) => {
    if (
      path.node.name === "JestMockExtended" &&
      identifierReferenceCanRename(path)
    ) {
      path.node.name = "VitestMockExtended";
    }
  });
}

export function rewriteJestMockExtended(
  root: core.Collection,
  ctx: TransformContext,
  declared: boolean,
): void {
  const imports: any[] = [];
  let referenceCount = 0;
  let unsupportedCount = 0;
  root.find(j.ImportDeclaration).forEach((path: any) => {
    const kind = mockExtendedSpecifierKind(path.node.source?.value);
    if (kind === null) return;
    referenceCount += 1;
    if (kind === "deep" || !mockExtendedImportSupported(path.node)) {
      unsupportedCount += 1;
    } else {
      imports.push(path.node);
    }
  });
  root.find(j.ExportNamedDeclaration).forEach((path: any) => {
    if (mockExtendedSpecifierKind(path.node.source?.value) !== null) {
      referenceCount += 1;
      unsupportedCount += 1;
    }
  });
  root.find(j.ExportAllDeclaration).forEach((path: any) => {
    if (mockExtendedSpecifierKind(path.node.source?.value) !== null) {
      referenceCount += 1;
      unsupportedCount += 1;
    }
  });
  root.find(j.CallExpression).forEach((path: any) => {
    if (mockExtendedModuleCallKind(path.node) !== null) {
      referenceCount += 1;
      unsupportedCount += 1;
    }
  });
  if (referenceCount === 0) return;
  if (!declared) {
    ctx.blocked.push(
      "jest-mock-extended is imported but not declared in package.json",
    );
    return;
  }
  if (unsupportedCount > 0) {
    ctx.blocked.push("unsupported jest-mock-extended import");
    return;
  }
  let renameReferences = false;
  for (const node of imports) {
    const sourceNode = node.source;
    const raw = sourceNode?.raw ?? sourceNode?.extra?.raw;
    ctx.jestMockExtendedQuotes.push(
      typeof raw === "string" && raw.startsWith('"') ? '"' : "'",
    );
    for (const specifier of node.specifiers ?? []) {
      if (!isIdentifier(specifier.imported, "JestMockExtended")) continue;
      const imported = identifier("VitestMockExtended");
      transferComments(specifier.imported, imported);
      specifier.imported = imported;
      if (
        specifier.local === undefined ||
        specifier.local === null ||
        isIdentifier(specifier.local, "JestMockExtended")
      ) {
        const local = identifier("VitestMockExtended");
        transferComments(specifier.local, local);
        specifier.local = local;
        renameReferences = true;
      }
    }
    node.source = literal("vitest-mock-extended");
  }
  if (renameReferences) rewriteJestMockExtendedReferences(root);
}

export function rewriteTypes(
  root: core.Collection,
  jestFromGlobals: boolean,
): void {
  root.find(j.TSQualifiedName).forEach((path: any) => {
    const node = path.node;
    if (!isIdentifier(node.left, "jest") || node.right?.type !== "Identifier") {
      return;
    }
    const mapped = TYPE_MAP[node.right.name];
    if (mapped !== undefined) {
      if (mapped === "Mock" && path.parent?.node?.type === "TSTypeReference") {
        rewriteMockTypeParameters(path.parent.node, jestFromGlobals);
      }
      const replacement = identifier(mapped);
      transferComments(node, replacement);
      path.replace(replacement);
    }
  });
}

export function rewriteJestMemberApi(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.MemberExpression).forEach((path: any) => {
    const node = path.node;
    if (!isIdentifier(node.object, "jest") || !isGlobalJest(path)) {
      return;
    }
    if (!isIdentifier(node.property)) {
      ctx.blocked.push("computed Jest API access requires repair");
      return;
    }
    const method = node.property.name;
    if (
      method === "fn" &&
      isTypeScriptTransformFile(ctx.filePath) &&
      path.parent?.node?.type === "CallExpression" &&
      path.parent.node.callee === node
    ) {
      rewriteJestFnCallTypeParameters(path.parent.node);
    }
    if (method === "setTimeout") {
      const object = identifier("vi");
      transferComments(node.object, object);
      node.object = object;
      return;
    }
    if (method === "unstable_mockModule") {
      const object = identifier("vi");
      const property = identifier("doMock");
      transferComments(node.object, object);
      transferComments(node.property, property);
      node.object = object;
      node.property = property;
      return;
    }
    if (UNSUPPORTED_JEST_APIS.has(method)) {
      return;
    }
    if (method in TYPE_MAP) {
      return;
    }
    const object = identifier("vi");
    transferComments(node.object, object);
    node.object = object;
  });
}

export function rewriteGlobalFailCalls(root: core.Collection): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (!isIdentifier(node.callee, "fail")) {
      return;
    }
    if (path.scope?.lookup("fail") != null) {
      return;
    }
    node.callee = member("expect", "fail");
  });
}

function testFailingBase(node: any): string | null {
  if (!isIdentifier(node.property, "failing") || node.computed === true) {
    return null;
  }
  const object = node.object;
  if (isIdentifier(object, "test") || isIdentifier(object, "it")) {
    return object.name;
  }
  if (
    object?.type === "MemberExpression" &&
    object.computed !== true &&
    (isIdentifier(object.property, "only") ||
      isIdentifier(object.property, "skip")) &&
    (isIdentifier(object.object, "test") || isIdentifier(object.object, "it"))
  ) {
    return object.object.name;
  }
  return null;
}

export function rewriteTestFailing(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.MemberExpression).forEach((path: any) => {
    const node = path.node;
    const base = testFailingBase(node);
    if (base === null || path.scope?.lookup(base) != null) return;
    const parent = path.parent?.node;
    const each =
      parent?.type === "MemberExpression" &&
      parent.object === node &&
      parent.computed !== true &&
      isIdentifier(parent.property, "each");
    if (each) {
      ctx.blocked.push("test.failing.each requires manual conversion");
      return;
    }
    if (parent?.type !== "CallExpression" || parent.callee !== node) return;
    const replacement = identifier("fails");
    transferComments(node.property, replacement);
    node.property = replacement;
  });
}

function isMockLastCallMember(node: any): boolean {
  return (
    node?.type === "MemberExpression" &&
    node.computed !== true &&
    node.optional !== true &&
    isIdentifier(node.property, "lastCall") &&
    node.object?.type === "MemberExpression" &&
    node.object.computed !== true &&
    node.object.optional !== true &&
    isIdentifier(node.object.property, "mock")
  );
}

function nonNullAssertion(expression: any): any {
  const replacement = j.tsNonNullExpression(expression);
  transferComments(expression, replacement);
  if (Array.isArray(expression.comments)) expression.comments = [];
  return replacement;
}

export function rewriteLastCallDestructuring(
  root: core.Collection,
  ctx: TransformContext,
): void {
  if (!isTypeScriptTransformFile(ctx.filePath)) return;
  root.find(j.VariableDeclarator).forEach((path: any) => {
    const node = path.node;
    if (node.id?.type !== "ArrayPattern" || !isMockLastCallMember(node.init)) {
      return;
    }
    node.init = nonNullAssertion(node.init);
  });
  root.find(j.AssignmentExpression).forEach((path: any) => {
    const node = path.node;
    if (
      node.operator !== "=" ||
      node.left?.type !== "ArrayPattern" ||
      !isMockLastCallMember(node.right)
    ) {
      return;
    }
    node.right = nonNullAssertion(node.right);
  });
  root.find(j.MemberExpression).forEach((path: any) => {
    const node = path.node;
    if (
      node.optional === true ||
      node.object?.type === "TSNonNullExpression" ||
      !isMockLastCallMember(node.object)
    ) {
      return;
    }
    node.object = nonNullAssertion(node.object);
  });
}

function nonOptionalMemberWithProperty(node: any, property: string): boolean {
  return (
    node?.type === "MemberExpression" &&
    node.computed !== true &&
    node.optional !== true &&
    isIdentifier(node.property, property)
  );
}

function isMockCallsFindCall(node: any): boolean {
  if (node?.type !== "CallExpression" || node.optional === true) return false;
  const callee = node.callee;
  if (!nonOptionalMemberWithProperty(callee, "find")) return false;
  const calls = callee.object;
  if (!nonOptionalMemberWithProperty(calls, "calls")) return false;
  return nonOptionalMemberWithProperty(calls.object, "mock");
}

function mockCallsFindInsideNode(path: any, node: any): boolean {
  for (let current = path; current != null; current = current.parent) {
    if (current.node === node) return true;
  }
  return false;
}

function mockCallsFindShadowedWithinBoundary(
  path: any,
  boundary: any,
  name: string,
): boolean {
  for (
    let current = path.parent;
    current != null && current.node !== boundary;
    current = current.parent
  ) {
    if (mockCallsFindScopeIntroducesName(current.node, name)) return true;
  }
  return false;
}

function mockCallsFindNullishComparator(node: any): boolean {
  return (
    isIdentifier(node, "undefined") ||
    ["NullLiteral"].includes(node?.type) ||
    (["Literal"].includes(node?.type) && node.value === null) ||
    (node?.type === "UnaryExpression" && node.operator === "void")
  );
}

function mockCallsFindMatcherName(node: any): string | null {
  return isIdentifier(node) && typeof node.name === "string"
    ? (node.name as string)
    : null;
}

function mockCallsFindInvokedMatcher(path: any): string | null {
  const node = path?.node;
  if (
    !["MemberExpression", "OptionalMemberExpression"].includes(node?.type) ||
    path.parent?.node?.type !== "CallExpression" ||
    path.parent.node.callee !== node
  ) {
    return null;
  }
  return mockCallsFindMatcherName(node.property);
}

function mockCallsFindExpectNullishAssertion(path: any): boolean {
  const expectCallPath = path.parent;
  const expectCall = expectCallPath?.node;
  if (
    expectCall?.type !== "CallExpression" ||
    !isIdentifier(expectCall.callee, "expect") ||
    expectCall.arguments?.[0] !== path.node
  ) {
    return false;
  }
  const matchers = new Set([
    "toBeUndefined",
    "toBeDefined",
    "toBeTruthy",
    "toBeFalsy",
    "toBeNull",
  ]);
  const memberPath = expectCallPath.parent;
  const member = memberPath?.node;
  if (
    !["MemberExpression", "OptionalMemberExpression"].includes(member?.type) ||
    member.object !== expectCall
  ) {
    return false;
  }
  const directMatcher = mockCallsFindInvokedMatcher(memberPath);
  if (directMatcher !== null && matchers.has(directMatcher)) return true;
  if (!isIdentifier(member.property, "not")) return false;
  const negatedPath = memberPath.parent;
  const negated = negatedPath?.node;
  if (
    !["MemberExpression", "OptionalMemberExpression"].includes(negated?.type) ||
    negated.object !== member
  ) {
    return false;
  }
  const negatedMatcher = mockCallsFindInvokedMatcher(negatedPath);
  return negatedMatcher !== null && matchers.has(negatedMatcher);
}

function mockCallsFindReferenceIsNullishTested(path: any): boolean {
  const node = path.node;
  const parent = path.parent?.node;
  if (
    (parent?.type === "OptionalMemberExpression" && parent.object === node) ||
    (parent?.type === "MemberExpression" &&
      parent.object === node &&
      parent.optional === true) ||
    (parent?.type === "OptionalCallExpression" && parent.callee === node)
  ) {
    return true;
  }
  if (
    parent?.type === "UnaryExpression" &&
    parent.operator === "!" &&
    parent.argument === node
  ) {
    return true;
  }
  if (
    parent?.type === "UnaryExpression" &&
    parent.operator === "typeof" &&
    parent.argument === node
  ) {
    const comparison = path.parent?.parent?.node;
    if (
      comparison?.type === "BinaryExpression" &&
      ["===", "!==", "==", "!="].includes(comparison.operator)
    ) {
      const other =
        comparison.left === parent ? comparison.right : comparison.left;
      if (
        ["Literal", "StringLiteral"].includes(other?.type) &&
        other.value === "undefined"
      ) {
        return true;
      }
    }
  }
  if (
    [
      "IfStatement",
      "ConditionalExpression",
      "WhileStatement",
      "DoWhileStatement",
      "ForStatement",
    ].includes(parent?.type) &&
    parent.test === node
  ) {
    return true;
  }
  if (parent?.type === "LogicalExpression") {
    if (parent.operator === "??" && parent.left === node) return true;
    if (["&&", "||"].includes(parent.operator)) return true;
  }
  if (
    parent?.type === "BinaryExpression" &&
    ["===", "!==", "==", "!="].includes(parent.operator)
  ) {
    const other =
      parent.left === node
        ? parent.right
        : parent.right === node
          ? parent.left
          : null;
    if (other !== null && mockCallsFindNullishComparator(other)) return true;
  }
  return mockCallsFindExpectNullishAssertion(path);
}

function mockCallsFindLexicalBoundaryPath(path: any): any {
  const declarationPath = path.parent;
  const containerPath = declarationPath?.parent;
  if (
    ["Program", "BlockStatement", "StaticBlock"].includes(
      containerPath?.node?.type,
    )
  ) {
    return containerPath;
  }
  if (
    containerPath?.node?.type === "ForStatement" &&
    containerPath.node.init === declarationPath?.node
  ) {
    return containerPath;
  }
  if (
    ["ForInStatement", "ForOfStatement"].includes(containerPath?.node?.type) &&
    containerPath.node.left === declarationPath?.node
  ) {
    return containerPath;
  }
  if (
    containerPath?.node?.type === "SwitchCase" &&
    containerPath.parent?.node?.type === "SwitchStatement"
  ) {
    return containerPath.parent;
  }
  return null;
}

function mockCallsFindSimpleBindingCanAssert(
  root: core.Collection,
  path: any,
): boolean {
  const id = path.node.id;
  const declaration = path.parent?.node;
  if (
    !isIdentifier(id) ||
    typeof id.name !== "string" ||
    !["const", "let"].includes(declaration?.kind)
  ) {
    return false;
  }
  const boundaryPath = mockCallsFindLexicalBoundaryPath(path);
  const bindingScope = path.scope?.lookup(id.name);
  if (boundaryPath === null || bindingScope == null) return false;
  const boundary = boundaryPath.node;
  let directAccess = false;
  let nullishTested = false;
  for (const referencePath of root
    .find(j.Identifier, { name: id.name })
    .paths() as any[]) {
    if (
      referencePath.node === id ||
      !mockCallsFindIdentifierIsReference(referencePath) ||
      !mockCallsFindInsideNode(referencePath, boundary) ||
      referencePath.scope?.lookup(id.name) !== bindingScope ||
      mockCallsFindShadowedWithinBoundary(referencePath, boundary, id.name)
    ) {
      continue;
    }
    if (mockCallsFindReferenceIsNullishTested(referencePath)) {
      nullishTested = true;
      continue;
    }
    const parent = referencePath.parent?.node;
    if (
      parent?.type === "MemberExpression" &&
      parent.object === referencePath.node &&
      parent.optional !== true
    ) {
      directAccess = true;
    }
  }
  return directAccess && !nullishTested;
}

export function rewriteMockCallsFindNonNull(
  root: core.Collection,
  ctx: TransformContext,
): void {
  if (!isTypeScriptTransformFile(ctx.filePath)) return;
  root.find(j.VariableDeclarator).forEach((path: any) => {
    const node = path.node;
    if (node.id?.type !== "ArrayPattern" || !isMockCallsFindCall(node.init)) {
      return;
    }
    node.init = nonNullAssertion(node.init);
  });
  root.find(j.AssignmentExpression).forEach((path: any) => {
    const node = path.node;
    if (
      node.operator !== "=" ||
      node.left?.type !== "ArrayPattern" ||
      !isMockCallsFindCall(node.right)
    ) {
      return;
    }
    node.right = nonNullAssertion(node.right);
  });
  root.find(j.VariableDeclarator).forEach((path: any) => {
    const node = path.node;
    if (
      !isIdentifier(node.id) ||
      node.id.typeAnnotation != null ||
      !isMockCallsFindCall(node.init) ||
      !mockCallsFindSimpleBindingCanAssert(root, path)
    ) {
      return;
    }
    node.init = nonNullAssertion(node.init);
  });
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (!isMockCallsFindCall(node)) return;
    const parent = path.parent?.node;
    if (
      parent?.type === "MemberExpression" &&
      parent.object === node &&
      parent.optional !== true
    ) {
      parent.object = nonNullAssertion(node);
    }
  });
}

export function rewriteTimerConfig(root: core.Collection): void {
  // jest.useFakeTimers({ now }) stays vi.useFakeTimers({ now }): Vitest passes
  // FakeTimerInstallOpts (including now) to @sinonjs/fake-timers, as Jest does.
  root.find(j.BlockStatement).forEach((path: any) => {
    const body = path.node.body;
    for (let index = 0; index < body.length - 1; index += 1) {
      const first = body[index];
      const second = body[index + 1];
      const firstExpression = first?.expression;
      const secondExpression = second?.expression;
      if (
        first?.type === "ExpressionStatement" &&
        second?.type === "ExpressionStatement" &&
        firstExpression?.type === "CallExpression" &&
        isMember(firstExpression.callee, "vi", "advanceTimersByTime") &&
        secondExpression?.type === "AwaitExpression" &&
        secondExpression.argument?.type === "CallExpression" &&
        isMember(secondExpression.argument.callee, "Promise", "resolve")
      ) {
        firstExpression.callee = member("vi", "advanceTimersByTimeAsync");
        const replacement = j.expressionStatement({
          type: "AwaitExpression",
          argument: firstExpression,
        } as any);
        transferComments(first, replacement);
        body[index] = replacement;
        if ((second.comments ?? []).length === 0) {
          body.splice(index + 1, 1);
        }
      }
    }
  });
}

export function rewriteJestSetTimeout(root: core.Collection): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (
      !isMember(node.callee, "vi", "setTimeout") ||
      node.arguments.length !== 1
    )
      return;
    const timeout = node.arguments[0];
    node.callee = member("vi", "setConfig");
    node.arguments = [
      j.objectExpression([
        j.property("init", identifier("testTimeout"), timeout),
        j.property(
          "init",
          identifier("hookTimeout"),
          cloneWithoutComments(timeout),
        ),
      ]),
    ];
  });
}

export function reportUnsupported(
  root: core.Collection,
  ctx: TransformContext,
): void {
  let sawJest = false;
  for (const path of root.find(j.MemberExpression).paths() as any[]) {
    if (isIdentifier(path.node.object, "jest") && isGlobalJest(path)) {
      sawJest = true;
      if (
        isIdentifier(path.node.property) &&
        UNSUPPORTED_JEST_APIS.has(path.node.property.name)
      ) {
        ctx.blocked.push("unsupported Jest module API requires repair");
      }
    }
  }
  if (sawJest)
    ctx.blocked.push(
      "unrecognized Jest API remains after deterministic transforms",
    );
}
