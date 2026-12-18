/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import {
  callTypeParameters,
  canonicalBuiltin,
  cloneAst,
  DOMOCK_ORIGINAL_MARKER,
  identifier,
  importTypeQuery,
  isBuiltinSpecifier,
  isIdentifier,
  isMember,
  isTypeScriptTransformFile,
  j,
  literal,
  member,
  refuseOnce,
  requireCallbackInfo,
  staticStringLiteral,
  transferComments,
  type TransformContext,
} from "./shared.js";

const REFUSE_REQUIRE_MOCK_WRITE =
  "requireMock rewrite refused: the mocked module is written to, and Vitest module namespaces are read-only";

function isWriteToObject(
  node: any,
  isTarget: (object: any) => boolean,
): boolean {
  const memberObject = (target: any): any =>
    target?.type === "MemberExpression" ||
    target?.type === "OptionalMemberExpression"
      ? target.object
      : null;
  if (node?.type === "AssignmentExpression") {
    return isTarget(memberObject(node.left));
  }
  if (
    (node?.type === "UnaryExpression" && node.operator === "delete") ||
    node?.type === "UpdateExpression"
  ) {
    return isTarget(memberObject(node.argument));
  }
  if (node?.type !== "CallExpression") return false;
  const callee = node.callee;
  const objectCall =
    callee?.type === "MemberExpression" &&
    callee.object?.type === "Identifier" &&
    callee.object.name === "Object" &&
    callee.property?.type === "Identifier" &&
    ["assign", "defineProperty", "defineProperties", "setPrototypeOf"].includes(
      callee.property.name,
    );
  // spyOn/replaceProperty patch the object in place; on an ES module
  // namespace Vitest throws instead.
  const patchCall = ["jest", "vi"].some((object) =>
    ["spyOn", "replaceProperty"].some((method) =>
      isMember(callee, object, method),
    ),
  );
  return (objectCall || patchCall) && isTarget(node.arguments?.[0]);
}

/** True when the requireMock result (by binding or inline) is written to. */
function requireMockResultWritten(
  root: core.Collection,
  call: any,
  bindingName: string | null,
): boolean {
  const isTarget = (object: any): boolean =>
    object === call ||
    (object?.type === "TSAsExpression" && object.expression === call) ||
    (bindingName !== null &&
      object?.type === "Identifier" &&
      object.name === bindingName);
  return root
    .find(j.Node)
    .some((path: any) => isWriteToObject(path.node, isTarget));
}

function namedImportLocalNames(
  root: core.Collection,
): Map<string, Map<string, string>> {
  const imports = new Map<string, Map<string, string>>();
  root.find(j.ImportDeclaration).forEach((path: any) => {
    const source = path.node.source.value;
    if (typeof source !== "string" || path.node.importKind === "type") {
      return;
    }
    const specifiers = imports.get(source) ?? new Map<string, string>();
    for (const specifier of path.node.specifiers ?? []) {
      if (
        specifier.type !== "ImportSpecifier" ||
        specifier.importKind === "type"
      ) {
        continue;
      }
      const imported =
        typeof specifier.imported?.name === "string"
          ? specifier.imported.name
          : typeof specifier.imported?.value === "string"
            ? specifier.imported.value
            : null;
      if (imported !== null && typeof specifier.local?.name === "string") {
        specifiers.set(imported, specifier.local.name);
      }
    }
    imports.set(source, specifiers);
  });
  return imports;
}

export function rewriteRequireMockNamedImports(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const imports = namedImportLocalNames(root);
  root.find(j.MemberExpression).forEach((path: any) => {
    const node = path.node;
    const call = node.object;
    if (
      node.computed === true ||
      !isIdentifier(node.property) ||
      call?.type !== "CallExpression" ||
      !(
        isMember(call.callee, "jest", "requireMock") ||
        isMember(call.callee, "vi", "requireMock")
      ) ||
      !["Literal", "StringLiteral"].includes(call.arguments?.[0]?.type) ||
      typeof call.arguments[0].value !== "string"
    ) {
      return;
    }
    const localName = imports
      .get(call.arguments[0].value)
      ?.get(node.property.name);
    if (localName === undefined) {
      return;
    }
    const replacement = {
      type: "CallExpression",
      callee: member("vi", "mocked"),
      arguments: [identifier(localName)],
    } as any;
    transferComments(call, replacement);
    transferComments(node, replacement);
    path.replace(replacement);
    ctx.pattern = true;
  });
}

function factoryMockSpecifier(node: any): string | null {
  if (
    !(
      isMember(node?.callee, "jest", "mock") ||
      isMember(node?.callee, "vi", "mock")
    ) ||
    !Array.isArray(node?.arguments) ||
    node.arguments.length < 2 ||
    !["ArrowFunctionExpression", "FunctionExpression"].includes(
      node.arguments[1]?.type,
    )
  ) {
    return null;
  }
  return staticStringLiteral(node.arguments[0]);
}

function scopedRequireMockContainer(path: any): any {
  for (let current = path.parent; current != null; current = current.parent) {
    if (
      ![
        "ArrowFunctionExpression",
        "FunctionExpression",
        "FunctionDeclaration",
        "ObjectMethod",
        "ClassMethod",
        "ClassPrivateMethod",
      ].includes(current.node?.type)
    ) {
      continue;
    }
    const callback = requireCallbackInfo(current);
    if (
      ["plain", "each"].includes(callback.kind ?? "") &&
      ["describe", "it", "test", "beforeEach", "beforeAll"].includes(
        callback.baseName ?? "",
      )
    ) {
      return current;
    }
  }
  return null;
}

function nearestVariableDeclaratorWithin(path: any, boundary: any): any {
  let current = path.parent;
  while (current != null && current.node !== boundary.node) {
    if (current.node?.type === "VariableDeclarator") return current;
    current = current.parent;
  }
  return null;
}

function requireMockDetails(
  call: any,
): { specifier: string; typeParameters: any[] | null } | null {
  if (
    call?.type !== "CallExpression" ||
    !isMember(call.callee, "jest", "requireMock") ||
    call.arguments?.length !== 1
  ) {
    return null;
  }
  const specifier = staticStringLiteral(call.arguments[0]);
  const typeParameters = callTypeParameters(call);
  if (
    specifier === null ||
    (typeParameters !== null && typeParameters.length !== 1)
  ) {
    return null;
  }
  return { specifier, typeParameters };
}

function requireMockMemberCall(expression: any): any {
  let current = expression;
  while (
    current?.type === "MemberExpression" ||
    current?.type === "OptionalMemberExpression"
  ) {
    current = current.object;
    while (current?.type === "TSAsExpression") current = current.expression;
  }
  return requireMockDetails(current) === null ? null : current;
}

export function rewriteTopLevelRequireMock(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const program = root.nodes()[0].program;
  const callPaths = new Map<any, any>();
  root.find(j.CallExpression).forEach((path: any) => {
    callPaths.set(path.node, path);
  });
  const factoryMocks = new Set<string>();
  root.find(j.CallExpression).forEach((path: any) => {
    const specifier = factoryMockSpecifier(path.node);
    if (specifier !== null) factoryMocks.add(specifier);
  });
  const topLevelFactoryMocks = new Set<string>();
  for (const statement of program.body ?? []) {
    if (statement?.type !== "ExpressionStatement") continue;
    const specifier = factoryMockSpecifier(statement.expression);
    if (specifier !== null) topLevelFactoryMocks.add(specifier);
  }
  const rewrites: {
    readonly declaration: any;
    readonly init: any;
    readonly hasTypeAssertion: boolean;
    readonly call: any;
    readonly specifier: string;
    readonly typeParam: any;
    readonly scopedPath?: any;
    readonly memberAccess?: boolean;
    name?: string;
  }[] = [];
  for (const statement of program.body ?? []) {
    if (
      statement?.type !== "VariableDeclaration" ||
      statement.kind !== "const" ||
      statement.declarations.length !== 1
    ) {
      continue;
    }
    const declaration = statement.declarations[0];
    const init = declaration?.init;
    if (init == null) continue;
    const hasTypeAssertion = init.type === "TSAsExpression";
    const expression = hasTypeAssertion ? init.expression : init;
    const directDetails = requireMockDetails(expression);
    const memberCall =
      directDetails === null ? requireMockMemberCall(expression) : null;
    const call = directDetails === null ? memberCall : expression;
    const details =
      directDetails ??
      (memberCall === null ? null : requireMockDetails(memberCall));
    if (
      details === null ||
      call === null ||
      (details.typeParameters !== null &&
        hasTypeAssertion &&
        memberCall === null) ||
      !factoryMocks.has(details.specifier)
    ) {
      continue;
    }
    if (
      requireMockResultWritten(
        root,
        call,
        declaration.id?.type === "Identifier" ? declaration.id.name : null,
      )
    ) {
      refuseOnce(ctx, REFUSE_REQUIRE_MOCK_WRITE);
      continue;
    }
    rewrites.push({
      declaration,
      init,
      hasTypeAssertion,
      call,
      specifier: details.specifier,
      typeParam: details.typeParameters?.[0] ?? null,
      memberAccess: memberCall !== null,
    });
  }

  const usesDynamicModuleMocking = root
    .find(j.CallExpression)
    .some(
      (path: any) =>
        isMember(path.node.callee, "jest", "resetModules") ||
        isMember(path.node.callee, "vi", "resetModules") ||
        isMember(path.node.callee, "jest", "doMock") ||
        isMember(path.node.callee, "vi", "doMock"),
    );
  if (!usesDynamicModuleMocking) {
    root.find(j.CallExpression).forEach((path: any) => {
      const call = path.node;
      const details = requireMockDetails(call);
      if (
        details === null ||
        (details.typeParameters !== null &&
          path.parent?.node?.type === "TSAsExpression") ||
        !topLevelFactoryMocks.has(details.specifier)
      ) {
        return;
      }
      const container = scopedRequireMockContainer(path);
      if (container === null) return;
      const declarator = nearestVariableDeclaratorWithin(path, container);
      const bindingName =
        declarator?.node.id?.type === "Identifier"
          ? declarator.node.id.name
          : null;
      if (requireMockResultWritten(root, call, bindingName)) {
        refuseOnce(ctx, REFUSE_REQUIRE_MOCK_WRITE);
        return;
      }
      rewrites.push({
        declaration: null,
        init: null,
        hasTypeAssertion: false,
        call,
        specifier: details.specifier,
        typeParam: details.typeParameters?.[0] ?? null,
        scopedPath: path,
      });
    });
  }
  if (rewrites.length === 0) return;

  const usedNames = new Set<string>();
  root.find(j.Identifier).forEach((path: any) => {
    usedNames.add(path.node.name);
  });
  root.find(j.JSXIdentifier).forEach((path: any) => {
    usedNames.add(path.node.name);
  });
  const importNames = new Map<string, string>();
  const importNameFor = (specifier: string): string => {
    const existing = importNames.get(specifier);
    if (existing !== undefined) return existing;
    const base = `__mock_${specifier.replace(/[^A-Za-z0-9_$]/g, "")}`;
    let candidate = base;
    for (let suffix = 2; usedNames.has(candidate); suffix += 1) {
      candidate = `${base}${String(suffix)}`;
    }
    usedNames.add(candidate);
    importNames.set(specifier, candidate);
    return candidate;
  };
  for (const rewrite of rewrites) {
    rewrite.name = importNameFor(rewrite.specifier);
  }
  ctx.topLevelRequireMockImportNames.push(...importNames.values());

  let insertionIndex = 0;
  for (let index = 0; index < (program.body ?? []).length; index += 1) {
    if (program.body[index]?.type === "ImportDeclaration") {
      insertionIndex = index + 1;
    }
  }
  const namespaceImports = [...importNames.entries()].map(([specifier, name]) =>
    j.importDeclaration(
      [j.importNamespaceSpecifier(identifier(name))],
      literal(specifier),
    ),
  );
  const originalFirstStatement = program.body?.[0];
  const firstNamespaceImport = namespaceImports[0];
  program.body.splice(insertionIndex, 0, ...namespaceImports);
  if (
    insertionIndex === 0 &&
    originalFirstStatement != null &&
    firstNamespaceImport !== undefined
  ) {
    const leading = (originalFirstStatement.comments ?? []).filter(
      (comment: any) =>
        comment.leading === true &&
        comment.parallelBlitzKeepWithStatement !== true,
    );
    if (leading.length > 0) {
      originalFirstStatement.comments = (
        originalFirstStatement.comments ?? []
      ).filter((comment: any) => !leading.includes(comment));
      firstNamespaceImport.comments = [
        ...leading.map((comment: any) => cloneAst(comment, true)),
        ...(firstNamespaceImport.comments ?? []),
      ];
    }
  }

  const javaScriptFile = /\.(?:jsx?|mjs|cjs)$/i.test(ctx.filePath);
  for (const rewrite of rewrites) {
    const name = rewrite.name;
    if (name === undefined) continue;
    const namespaceReference = identifier(name);
    transferComments(rewrite.call.callee, namespaceReference);
    transferComments(rewrite.call, namespaceReference);
    if (rewrite.memberAccess === true) {
      let replacement = namespaceReference;
      if (!javaScriptFile) {
        if (rewrite.typeParam !== null) {
          replacement = {
            type: "TSAsExpression",
            expression: {
              type: "TSAsExpression",
              expression: namespaceReference,
              typeAnnotation: { type: "TSUnknownKeyword" },
            },
            typeAnnotation: rewrite.typeParam,
          };
        } else {
          replacement = {
            type: "TSAsExpression",
            expression: namespaceReference,
            typeAnnotation: { type: "TSAnyKeyword" },
          };
        }
      }
      callPaths
        .get(rewrite.call)
        ?.replace(
          replacement.type === "TSAsExpression"
            ? { type: "ParenthesizedExpression", expression: replacement }
            : replacement,
        );
      ctx.pattern = true;
      continue;
    }
    if (rewrite.scopedPath !== undefined) {
      let replacement = namespaceReference;
      if (!javaScriptFile) {
        if (rewrite.typeParam !== null) {
          replacement = {
            type: "TSAsExpression",
            expression: {
              type: "TSAsExpression",
              expression: namespaceReference,
              typeAnnotation: { type: "TSUnknownKeyword" },
            },
            typeAnnotation: rewrite.typeParam,
          };
        } else {
          const assertion =
            rewrite.scopedPath.parent?.node?.type === "TSAsExpression" &&
            rewrite.scopedPath.parent.node.expression === rewrite.call
              ? rewrite.scopedPath.parent.node
              : null;
          if (assertion === null) {
            replacement = {
              type: "TSAsExpression",
              expression: namespaceReference,
              typeAnnotation: { type: "TSAnyKeyword" },
            };
          } else if (assertion.typeAnnotation?.type !== "TSAnyKeyword") {
            replacement = {
              type: "ParenthesizedExpression",
              expression: {
                type: "TSAsExpression",
                expression: namespaceReference,
                typeAnnotation: { type: "TSAnyKeyword" },
              },
            };
          }
        }
      }
      const parentPath = rewrite.scopedPath.parent;
      const parent = parentPath?.node;
      const directInitializer =
        parent?.type === "VariableDeclarator" && parent.init === rewrite.call;
      const directAssertionInitializer =
        parent?.type === "TSAsExpression" &&
        parent.expression === rewrite.call &&
        parentPath.parent?.node?.type === "VariableDeclarator" &&
        parentPath.parent.node.init === parent;
      const needsParentheses =
        replacement.type === "TSAsExpression" &&
        !directInitializer &&
        !directAssertionInitializer;
      rewrite.scopedPath.replace(
        needsParentheses
          ? { type: "ParenthesizedExpression", expression: replacement }
          : replacement,
      );
      ctx.pattern = true;
      continue;
    }
    if (javaScriptFile) {
      transferComments(rewrite.init, namespaceReference);
      rewrite.declaration.init = namespaceReference;
    } else if (rewrite.typeParam !== null) {
      rewrite.declaration.init = {
        type: "TSAsExpression",
        expression: {
          type: "TSAsExpression",
          expression: namespaceReference,
          typeAnnotation: { type: "TSUnknownKeyword" },
        },
        typeAnnotation: rewrite.typeParam,
      };
    } else if (!rewrite.hasTypeAssertion) {
      rewrite.declaration.init = {
        type: "TSAsExpression",
        expression: namespaceReference,
        typeAnnotation: { type: "TSAnyKeyword" },
      };
    } else if (rewrite.init.typeAnnotation?.type === "TSAnyKeyword") {
      rewrite.init.expression = namespaceReference;
    } else {
      rewrite.init.expression = {
        type: "ParenthesizedExpression",
        expression: {
          type: "TSAsExpression",
          expression: namespaceReference,
          typeAnnotation: { type: "TSAnyKeyword" },
        },
      };
    }
    ctx.pattern = true;
  }
}

function nodeContains(ancestor: any, path: any): boolean {
  for (let current = path; current != null; current = current.parent) {
    if (current.node === ancestor) return true;
  }
  return false;
}

function scopeDeclaredWithin(path: any, name: string, container: any): boolean {
  const scope = path.scope?.lookup(name);
  if (scope == null) return false;
  for (let current = scope; current != null; current = current.parent) {
    if (current.node === container) return true;
  }
  return false;
}

function bindingAssignedAt(path: any, boundary: any): boolean {
  let child = path;
  for (
    let current = path.parent;
    current != null && current.node !== boundary;
    current = current.parent
  ) {
    const node = current.node;
    if (node.type === "AssignmentExpression" && node.left === child.node) {
      return true;
    }
    if (node.type === "UpdateExpression" && node.argument === child.node) {
      return true;
    }
    if (
      ["ForInStatement", "ForOfStatement"].includes(node.type) &&
      node.left === child.node
    ) {
      return true;
    }
    child = current;
  }
  return false;
}

function doMockBuiltinOriginalRequire(
  statement: any,
): { id: any; specifier: string; property: any; init: any } | null {
  if (
    statement?.type !== "VariableDeclaration" ||
    statement.kind !== "const" ||
    statement.declarations?.length !== 1
  ) {
    return null;
  }
  const declarator = statement.declarations[0];
  if (
    declarator?.type !== "VariableDeclarator" ||
    !isIdentifier(declarator.id)
  ) {
    return null;
  }
  let call = declarator.init;
  let property: any = null;
  if (call?.type === "MemberExpression") {
    if (call.computed === true || !isIdentifier(call.property)) return null;
    property = call.property;
    call = call.object;
  }
  if (
    call?.type !== "CallExpression" ||
    !isIdentifier(call.callee, "require") ||
    call.arguments?.length !== 1 ||
    !["Literal", "StringLiteral"].includes(call.arguments[0]?.type) ||
    typeof call.arguments[0].value !== "string" ||
    !isBuiltinSpecifier(call.arguments[0].value)
  ) {
    return null;
  }
  return {
    id: declarator.id,
    specifier: call.arguments[0].value,
    property,
    init: declarator.init,
  };
}

/**
 * Folds `const <id> = require('<builtin>')[.<prop>]` that sits immediately
 * before a `vi.doMock('<builtin>', factory)` into that factory, reading the
 * real module through `importOriginal`, when `<id>` is used only inside the
 * factory.
 *
 * Vitest docs (docs/api/vi.md, v4.1.12):
 * - `vi.mock`: "Unlike in jest, the factory can be asynchronous. You can use
 *   vi.importActual or a helper with the factory passed in as the first
 *   argument, and get the original module inside."
 * - `vi.doMock`: "The same as vi.mock, but it's not hoisted"
 * - `vi.importActual`: "Imports module, bypassing all checks if it should be
 *   mocked."
 */
export function rewriteDoMockBuiltinOriginal(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const typed = isTypeScriptTransformFile(ctx.filePath);
  const matches: {
    statement: any;
    body: any[];
    source: { id: any; specifier: string; property: any; init: any };
    mockSpecifier: string;
    factory: any;
  }[] = [];
  root.find(j.VariableDeclaration).forEach((path: any) => {
    const statement = path.node;
    const listPath = path.parent;
    const owner = listPath?.parent?.node;
    if (
      listPath?.node?.type !== "BlockStatement" ||
      !Array.isArray(listPath.node.body) ||
      ![
        "FunctionDeclaration",
        "FunctionExpression",
        "ArrowFunctionExpression",
        "ObjectMethod",
        "ClassMethod",
      ].includes(owner?.type) ||
      owner.body !== listPath.node
    ) {
      return;
    }
    const body: any[] = listPath.node.body;
    const index = body.indexOf(statement);
    if (index === -1) return;
    const source = doMockBuiltinOriginalRequire(statement);
    if (source === null) return;
    if (path.scope?.lookup("require") != null) return;
    const next = body[index + 1];
    const call = next?.type === "ExpressionStatement" ? next.expression : null;
    if (
      call?.type !== "CallExpression" ||
      !(
        isMember(call.callee, "vi", "doMock") ||
        isMember(call.callee, "jest", "doMock")
      ) ||
      call.arguments?.length !== 2 ||
      !["Literal", "StringLiteral"].includes(call.arguments[0]?.type) ||
      typeof call.arguments[0].value !== "string" ||
      canonicalBuiltin(call.arguments[0].value) !==
        canonicalBuiltin(source.specifier)
    ) {
      return;
    }
    const mockSpecifier: string = call.arguments[0].value;
    const factory = call.arguments[1];
    if (
      !["ArrowFunctionExpression", "FunctionExpression"].includes(
        factory?.type,
      ) ||
      (factory.params ?? []).length !== 0 ||
      factory.async === true ||
      factory.generator === true
    ) {
      return;
    }
    const name: string = source.id.name;
    const factoryPath = listPath.get(
      "body",
      index + 1,
      "expression",
      "arguments",
      1,
    );
    if (factoryPath?.node !== factory) return;
    const factoryCollection = j(factoryPath);
    let conflict = false;
    factoryCollection.find(j.Identifier).forEach((identifierPath: any) => {
      const identifierName = identifierPath.node.name;
      if (
        identifierName === "importOriginal" ||
        (identifierName === name &&
          scopeDeclaredWithin(identifierPath, identifierName, factory))
      ) {
        conflict = true;
      }
      if (
        factory.type === "FunctionExpression" &&
        identifierName === "arguments"
      ) {
        conflict = true;
      }
    });
    if (
      factory.type === "FunctionExpression" &&
      factoryCollection.find(j.ThisExpression).size() > 0
    ) {
      conflict = true;
    }
    if (conflict) return;
    const declaringScope = path.scope?.lookup(name);
    if (declaringScope == null) return;
    const outsideUse = j(declaringScope.path)
      .find(j.Identifier, { name })
      .paths()
      .some(
        (identifierPath: any) =>
          identifierPath.node !== source.id &&
          identifierPath.scope?.lookup(name) === declaringScope &&
          (!nodeContains(factory, identifierPath) ||
            bindingAssignedAt(identifierPath, factory)),
      );
    if (outsideUse) return;
    matches.push({ statement, body, source, mockSpecifier, factory });
  });
  for (const { statement, body, source, mockSpecifier, factory } of matches) {
    const index = body.indexOf(statement);
    if (index === -1) continue;
    const name: string = source.id.name;
    const original: any = {
      type: "CallExpression",
      callee: identifier("importOriginal"),
      ...(typed
        ? {
            typeParameters: {
              type: "TSTypeParameterInstantiation",
              params: [importTypeQuery(mockSpecifier)],
            },
          }
        : {}),
      arguments: [],
    };
    const awaited: any = { type: "AwaitExpression", argument: original };
    const init =
      source.property === null
        ? awaited
        : j.memberExpression(awaited, identifier(source.property.name));
    const declaration: any = j.variableDeclaration("const", [
      j.variableDeclarator(identifier(name), init),
    ]);
    transferComments(statement, declaration);
    declaration.comments = [
      ...(declaration.comments ?? []),
      j.commentLine(DOMOCK_ORIGINAL_MARKER, false, true),
    ];
    if (factory.body?.type === "BlockStatement") {
      factory.body.body.unshift(declaration);
    } else {
      const returned = factory.body;
      if (returned?.extra?.parenthesized === true) {
        returned.extra = { ...returned.extra, parenthesized: false };
      }
      factory.body = j.blockStatement([
        declaration,
        j.returnStatement(returned),
      ]);
      factory.expression = false;
    }
    factory.async = true;
    factory.params = [identifier("importOriginal")];
    body.splice(index, 1);
    ctx.pattern = true;
  }
}
