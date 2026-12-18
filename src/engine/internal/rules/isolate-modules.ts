/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import {
  cloneAst,
  identifier,
  isFunctionLikeNode,
  isGlobalJest,
  isIdentifier,
  isMember,
  j,
  member,
  memberPropertyName,
  requireCallbackInfo,
  staticStringLiteral,
  transferComments,
  type TransformContext,
} from "./shared.js";

const ISOLATE_FORBIDDEN_MODULE_METHODS = new Set([
  "isolateModules",
  "isolateModulesAsync",
  "resetModules",
  "doMock",
  "mock",
  "unmock",
  "doUnmock",
  "requireActual",
  "requireMock",
  "importActual",
  "importMock",
]);

function isDynamicModuleCall(node: any): boolean {
  return (
    node?.type === "CallExpression" &&
    (isIdentifier(node.callee, "require") || node.callee?.type === "Import")
  );
}

function eachAstNode(value: any, visit: (node: any) => void): void {
  if (Array.isArray(value)) {
    for (const entry of value) eachAstNode(entry, visit);
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (typeof value.type === "string") visit(value);
  for (const [key, entry] of Object.entries(value)) {
    if (["loc", "range", "start", "end", "tokens"].includes(key)) continue;
    if (entry !== null && (typeof entry === "object" || Array.isArray(entry))) {
      eachAstNode(entry, visit);
    }
  }
}

function containsIsolateFactoryForbidden(node: any): boolean {
  let found = false;
  eachAstNode(node, (part: any) => {
    if (found) return;
    if (isDynamicModuleCall(part)) {
      found = true;
      return;
    }
    const property = memberPropertyName(part);
    if (
      part?.type === "MemberExpression" &&
      ["requireActual", "requireMock", "importActual", "importMock"].includes(
        property ?? "",
      )
    ) {
      found = true;
    }
  });
  return found;
}

function containsIsolateTrailingForbidden(
  node: any,
  allowAwait = false,
): boolean {
  const visit = (value: any, nestedFunction: boolean): boolean => {
    if (Array.isArray(value)) {
      return value.some((entry) => visit(entry, nestedFunction));
    }
    if (value === null || typeof value !== "object") return false;
    if (typeof value.type !== "string") {
      return Object.values(value).some((entry) => visit(entry, nestedFunction));
    }
    if (isDynamicModuleCall(value)) return true;
    const property = memberPropertyName(value);
    if (
      value.type === "MemberExpression" &&
      ["jest", "vi"].includes(value.object?.name) &&
      ISOLATE_FORBIDDEN_MODULE_METHODS.has(property ?? "")
    ) {
      return true;
    }
    const functionNode = [
      "ArrowFunctionExpression",
      "FunctionExpression",
      "FunctionDeclaration",
      "ObjectMethod",
      "ClassMethod",
      "ClassPrivateMethod",
    ].includes(value.type);
    const innerNested = nestedFunction || functionNode;
    if (
      !innerNested &&
      (["ReturnStatement", "YieldExpression", "ThisExpression"].includes(
        value.type,
      ) ||
        (value.type === "AwaitExpression" && !allowAwait))
    ) {
      return true;
    }
    if (!innerNested && isIdentifier(value, "arguments")) return true;
    for (const [key, entry] of Object.entries(value)) {
      if (["loc", "range", "start", "end", "tokens"].includes(key)) continue;
      if (
        entry !== null &&
        (typeof entry === "object" || Array.isArray(entry)) &&
        visit(entry, innerNested)
      ) {
        return true;
      }
    }
    return false;
  };
  return visit(node, false);
}

function isolateDoMockStatement(statement: any): string | null {
  const expression = statement?.expression;
  if (
    statement?.type !== "ExpressionStatement" ||
    expression?.type !== "CallExpression" ||
    expression.arguments?.length !== 2 ||
    !isMember(expression.callee, "vi", "doMock")
  ) {
    return null;
  }
  const specifier = staticStringLiteral(expression.arguments[0]);
  const factory = expression.arguments[1];
  if (
    specifier === null ||
    (!specifier.startsWith("./") && !specifier.startsWith("../")) ||
    !["ArrowFunctionExpression", "FunctionExpression"].includes(
      factory?.type,
    ) ||
    containsIsolateFactoryForbidden(factory)
  ) {
    return null;
  }
  return specifier;
}

function isolateObjectPattern(pattern: any, allowDefaultKey = false): boolean {
  if (pattern?.type !== "ObjectPattern") return false;
  const properties = pattern.properties ?? [];
  if (properties.length === 0) return false;
  return properties.every((property: any) => {
    if (
      property?.type !== "ObjectProperty" ||
      property.computed === true ||
      property.key?.type !== "Identifier" ||
      property.value?.type !== "Identifier"
    ) {
      return false;
    }
    return (
      (allowDefaultKey || property.key.name !== "default") &&
      property.value.name !== "default"
    );
  });
}

function isolateRequireStatement(statement: any): any {
  if (
    statement?.type !== "VariableDeclaration" ||
    statement.kind !== "const" ||
    statement.declarations?.length !== 1
  ) {
    return null;
  }
  const declarator = statement.declarations[0];
  const init = declarator?.init;
  const specifier =
    init?.type === "CallExpression" && isIdentifier(init.callee, "require")
      ? staticStringLiteral(init.arguments?.[0])
      : null;
  if (
    init?.type !== "CallExpression" ||
    !isIdentifier(init.callee, "require") ||
    init.arguments?.length !== 1 ||
    specifier === null ||
    (!specifier.startsWith("./") && !specifier.startsWith("../")) ||
    (declarator.id?.type !== "Identifier" &&
      !isolateObjectPattern(declarator.id))
  ) {
    return null;
  }
  return declarator;
}

function isolateAwaitImportStatement(statement: any): any {
  if (
    statement?.type !== "VariableDeclaration" ||
    statement.kind !== "const" ||
    statement.declarations?.length !== 1
  ) {
    return null;
  }
  const declarator = statement.declarations[0];
  const init = declarator?.init;
  const call = init?.type === "AwaitExpression" ? init.argument : null;
  const specifier =
    call?.type === "CallExpression" && call.callee?.type === "Import"
      ? staticStringLiteral(call.arguments?.[0])
      : null;
  if (
    init?.type !== "AwaitExpression" ||
    call?.type !== "CallExpression" ||
    call.callee?.type !== "Import" ||
    call.arguments?.length !== 1 ||
    specifier === null ||
    (declarator.id?.type !== "Identifier" &&
      !isolateObjectPattern(declarator.id, true))
  ) {
    return null;
  }
  return declarator;
}

function isolateTestCallbackDetails(fnPath: any): {
  baseName: string | null;
  concurrent: boolean;
} {
  const call = fnPath.parent?.node;
  let concurrent = false;
  let computed = false;
  let base = call?.callee;
  while (base?.type === "MemberExpression") {
    if (base.property?.name === "concurrent") concurrent = true;
    if (base.computed === true) computed = true;
    base = base.object;
  }
  return {
    baseName: !computed && base?.type === "Identifier" ? base.name : null,
    concurrent,
  };
}

function isolateDeclaredNamesInPattern(pattern: any, out: Set<string>): void {
  if (pattern?.type === "Identifier") {
    out.add(pattern.name);
    return;
  }
  if (pattern?.type === "ObjectPattern") {
    for (const property of pattern.properties ?? []) {
      isolateDeclaredNamesInPattern(property.value ?? property.argument, out);
    }
    return;
  }
  if (pattern?.type === "ArrayPattern") {
    for (const element of pattern.elements ?? []) {
      isolateDeclaredNamesInPattern(element, out);
    }
    return;
  }
  if (
    pattern?.type === "RestElement" ||
    pattern?.type === "AssignmentPattern"
  ) {
    isolateDeclaredNamesInPattern(pattern.argument ?? pattern.left, out);
  }
}

function isolateDeclaredNames(callbackBody: any): Set<string> {
  const names = new Set<string>();
  const collect = (value: any, nestedFunction: boolean): void => {
    if (Array.isArray(value)) {
      for (const entry of value) collect(entry, nestedFunction);
      return;
    }
    if (value === null || typeof value !== "object") return;
    if (typeof value.type !== "string") {
      for (const entry of Object.values(value)) collect(entry, nestedFunction);
      return;
    }
    const functionNode = [
      "ArrowFunctionExpression",
      "FunctionExpression",
      "FunctionDeclaration",
      "ObjectMethod",
      "ClassMethod",
      "ClassPrivateMethod",
    ].includes(value.type);
    if (!nestedFunction) {
      if (value.type === "VariableDeclarator") {
        isolateDeclaredNamesInPattern(value.id, names);
      } else if (
        ["FunctionDeclaration", "ClassDeclaration"].includes(value.type) &&
        value.id?.type === "Identifier"
      ) {
        names.add(value.id.name);
      }
    }
    const innerNested = nestedFunction || functionNode;
    for (const [key, entry] of Object.entries(value)) {
      if (["loc", "range", "start", "end", "tokens"].includes(key)) continue;
      if (
        entry !== null &&
        (typeof entry === "object" || Array.isArray(entry))
      ) {
        collect(entry, innerNested);
      }
    }
  };
  collect(callbackBody, false);
  return names;
}

function isolateIdentifierAppears(
  value: any,
  names: ReadonlySet<string>,
  skipNode: any,
): boolean {
  if (value === skipNode) return false;
  if (Array.isArray(value)) {
    return value.some((entry) =>
      isolateIdentifierAppears(entry, names, skipNode),
    );
  }
  if (value === null || typeof value !== "object") return false;
  if (
    value.type === "Identifier" &&
    typeof value.name === "string" &&
    names.has(value.name)
  ) {
    return true;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (["loc", "range", "start", "end", "tokens"].includes(key)) continue;
    if (
      entry !== null &&
      (typeof entry === "object" || Array.isArray(entry)) &&
      isolateIdentifierAppears(entry, names, skipNode)
    ) {
      return true;
    }
  }
  return false;
}

function isolateNonReferenceIdentifier(path: any): boolean {
  const parent = path.parent?.node;
  return (
    (parent?.type === "MemberExpression" &&
      parent.property === path.node &&
      parent.computed !== true) ||
    (["ObjectProperty", "Property"].includes(parent?.type) &&
      parent.key === path.node &&
      parent.value !== path.node) ||
    ([
      "VariableDeclarator",
      "FunctionDeclaration",
      "FunctionExpression",
      "ClassDeclaration",
      "ClassExpression",
    ].includes(parent?.type) &&
      parent.id === path.node)
  );
}

function isolateInsideNode(path: any, node: any): boolean {
  for (let current = path; current != null; current = current.parent) {
    if (current.node === node) return true;
  }
  return false;
}

function isolateReadOnlyMemberUse(identifierPath: any): boolean {
  const parent = identifierPath.parent?.node;
  if (
    !["MemberExpression", "OptionalMemberExpression"].includes(parent?.type) ||
    parent.object !== identifierPath.node ||
    parent.computed === true ||
    parent.property?.type !== "Identifier" ||
    parent.property.name === "default"
  ) {
    return false;
  }
  const memberPath = identifierPath.parent;
  const use = memberPath.parent?.node;
  if (
    (use?.type === "AssignmentExpression" &&
      (use.left === memberPath.node || use.left === identifierPath.node)) ||
    (use?.type === "UpdateExpression" && use.argument === memberPath.node) ||
    (use?.type === "UnaryExpression" &&
      use.operator === "delete" &&
      use.argument === memberPath.node)
  ) {
    return false;
  }
  return true;
}

function isolateIdentifierUsesAreNamespaceReads(
  root: core.Collection,
  declarationId: any,
  callbackBody: any,
): boolean {
  const name = declarationId.name;
  let declarationPath: any = null;
  root.find(j.Identifier, { name }).forEach((path: any) => {
    if (path.node === declarationId) declarationPath = path;
  });
  if (declarationPath === null) return false;
  const bindingScope = declarationPath.scope?.lookup(name);
  let valid = true;
  root.find(j.Identifier, { name }).forEach((path: any) => {
    if (!valid || path.node === declarationId) return;
    if (!isolateInsideNode(path, callbackBody)) return;
    if (isolateNonReferenceIdentifier(path)) return;
    if (
      bindingScope !== undefined &&
      bindingScope !== null &&
      path.scope?.lookup(name) !== bindingScope
    ) {
      return;
    }
    if (!isolateReadOnlyMemberUse(path)) valid = false;
  });
  return valid;
}

interface IsolateCandidate {
  readonly path: any;
  readonly statement: any;
  readonly callback: any;
  readonly callbackBody: any;
  readonly testCallback: any;
  readonly declaredNames: ReadonlySet<string>;
}

function validateIsolateStatement(
  path: any,
  root: core.Collection,
  mockedSpecifiers: ReadonlySet<string>,
): IsolateCandidate | null {
  const statement = path.node;
  const expression = statement?.expression;
  const asyncCall =
    expression?.type === "AwaitExpression" &&
    expression.argument?.type === "CallExpression" &&
    isMember(expression.argument.callee, "jest", "isolateModulesAsync")
      ? expression.argument
      : null;
  const asyncVariant = asyncCall !== null;
  const call = asyncCall ?? expression;
  if (
    statement?.type !== "ExpressionStatement" ||
    call?.type !== "CallExpression" ||
    call.arguments?.length !== 1 ||
    !isMember(
      call.callee,
      "jest",
      asyncVariant ? "isolateModulesAsync" : "isolateModules",
    ) ||
    !isGlobalJest(path)
  ) {
    return null;
  }
  const callback = call.arguments[0];
  if (
    callback?.type !== "ArrowFunctionExpression" ||
    (asyncVariant ? callback.async !== true : callback.async === true) ||
    callback.generator === true ||
    (callback.params ?? []).length !== 0 ||
    callback.body?.type !== "BlockStatement"
  ) {
    return null;
  }
  const bodyPath = path.parent;
  const fnPath = bodyPath?.parent;
  if (
    bodyPath?.node?.type !== "BlockStatement" ||
    bodyPath.node.body?.includes(statement) !== true ||
    !["ArrowFunctionExpression", "FunctionExpression"].includes(
      fnPath?.node?.type,
    ) ||
    fnPath.node.body !== bodyPath.node ||
    fnPath.node.generator === true ||
    (fnPath.node.params ?? []).length !== 0 ||
    (asyncVariant && fnPath.node.async !== true) ||
    requireCallbackInfo(fnPath).kind !== "plain"
  ) {
    return null;
  }
  const details = isolateTestCallbackDetails(fnPath);
  if (!["it", "test"].includes(details.baseName ?? "") || details.concurrent) {
    return null;
  }

  const body = callback.body.body ?? [];
  let index = 0;
  const doMockSpecifiers: string[] = [];
  while (index < body.length) {
    const specifier = isolateDoMockStatement(body[index]);
    if (specifier === null) break;
    doMockSpecifiers.push(specifier);
    index += 1;
  }
  if (!asyncVariant && doMockSpecifiers.length === 0) return null;
  if (doMockSpecifiers.some((specifier) => mockedSpecifiers.has(specifier))) {
    return null;
  }
  const declarator = asyncVariant
    ? isolateAwaitImportStatement(body[index])
    : isolateRequireStatement(body[index]);
  if (declarator === null) return null;
  index += 1;
  if (
    body
      .slice(index)
      .some((statementInTail: any) =>
        containsIsolateTrailingForbidden(statementInTail, asyncVariant),
      )
  ) {
    return null;
  }
  if (
    declarator.id.type === "Identifier" &&
    !isolateIdentifierUsesAreNamespaceReads(root, declarator.id, callback.body)
  ) {
    return null;
  }
  return {
    path,
    statement,
    callback,
    callbackBody: callback.body,
    testCallback: fnPath.node,
    declaredNames: isolateDeclaredNames(callback.body),
  };
}

function isolateInsideAnyNode(path: any, nodes: readonly any[]): boolean {
  return nodes.some((node) => isolateInsideNode(path, node));
}

function isolateInsideHookCallback(path: any): boolean {
  for (let current = path.parent; current != null; current = current.parent) {
    if (
      !["ArrowFunctionExpression", "FunctionExpression"].includes(
        current.node?.type,
      )
    ) {
      continue;
    }
    if (requireCallbackInfo(current).kind !== "plain") continue;
    const details = isolateTestCallbackDetails(current);
    if (["beforeEach", "afterEach"].includes(details.baseName ?? "")) {
      return true;
    }
  }
  return false;
}

function isolateFileLevelClean(
  root: core.Collection,
  candidates: readonly IsolateCandidate[],
): boolean {
  const convertedBodies = candidates.map((candidate) => candidate.callbackBody);
  let clean = true;
  root.find(j.CallExpression).forEach((path: any) => {
    if (!clean) return;
    const node = path.node;
    const dynamicLoad = isDynamicModuleCall(node);
    const property = memberPropertyName(node.callee);
    const reset =
      node.callee?.type === "MemberExpression" &&
      ["jest", "vi"].includes(node.callee.object?.name) &&
      property === "resetModules";
    if (!dynamicLoad && !reset) return;
    if (isolateInsideAnyNode(path, convertedBodies)) return;
    if (reset && isolateInsideHookCallback(path)) return;
    clean = false;
  });
  return clean;
}

interface IsolateHelperCandidate {
  readonly fn: any;
  readonly name: string;
  readonly statements: IsolateCandidate[];
  readonly calls: any[];
  readonly testCallbacks: any[];
}

function isolateTestOrHookCallback(path: any): any {
  for (let current = path.parent; current != null; current = current.parent) {
    if (!isFunctionLikeNode(current.node)) continue;
    const details = isolateTestCallbackDetails(current);
    const info = requireCallbackInfo(current);
    if (
      ["ArrowFunctionExpression", "FunctionExpression"].includes(
        current.node.type,
      ) &&
      ["plain", "each"].includes(info.kind ?? "") &&
      [
        "it",
        "test",
        "beforeAll",
        "beforeEach",
        "afterAll",
        "afterEach",
      ].includes(info.baseName ?? details.baseName ?? "")
    ) {
      return current.node;
    }
    return null;
  }
  return null;
}

function isolateModuleSpecifier(node: any): string | null {
  if (node?.type !== "CallExpression" || node.arguments?.length !== 1) {
    return null;
  }
  const specifier = staticStringLiteral(node.arguments[0]);
  return specifier !== null &&
    (specifier.startsWith("./") || specifier.startsWith("../"))
    ? specifier
    : null;
}

function isolateHelperCallbackConvertible(callbackBody: any): boolean {
  const visit = (value: any, nestedFunction: boolean): boolean => {
    if (Array.isArray(value)) {
      return value.some((entry) => visit(entry, nestedFunction));
    }
    if (value === null || typeof value !== "object") return false;
    if (typeof value.type !== "string") {
      return Object.values(value).some((entry) => visit(entry, nestedFunction));
    }
    if (isDynamicModuleCall(value)) {
      return (
        nestedFunction ||
        !isIdentifier(value.callee, "require") ||
        isolateModuleSpecifier(value) === null
      );
    }
    if (value.type === "MemberExpression") {
      const property = memberPropertyName(value);
      if (
        ["jest", "vi"].includes(value.object?.name) &&
        ISOLATE_FORBIDDEN_MODULE_METHODS.has(property ?? "") &&
        !["doMock", "requireActual"].includes(property ?? "")
      ) {
        return true;
      }
    }
    if (
      value.type === "CallExpression" &&
      isMember(value.callee, "jest", "requireActual") &&
      (nestedFunction || isolateModuleSpecifier(value) === null)
    ) {
      return true;
    }
    const functionNode = isFunctionLikeNode(value);
    if (
      !nestedFunction &&
      (["ReturnStatement", "YieldExpression", "ThisExpression"].includes(
        value.type,
      ) ||
        value.type === "AwaitExpression" ||
        isIdentifier(value, "arguments"))
    ) {
      return true;
    }
    const innerNested = nestedFunction || functionNode;
    for (const [key, entry] of Object.entries(value)) {
      if (["loc", "range", "start", "end", "tokens"].includes(key)) continue;
      if (
        entry !== null &&
        (typeof entry === "object" || Array.isArray(entry)) &&
        visit(entry, innerNested)
      ) {
        return true;
      }
    }
    return false;
  };
  return !visit(callbackBody, false);
}

function isolateHelperStatement(path: any): IsolateCandidate | null {
  const statement = path.node;
  const call = statement?.expression;
  if (
    statement?.type !== "ExpressionStatement" ||
    call?.type !== "CallExpression" ||
    call.arguments?.length !== 1 ||
    !isMember(call.callee, "jest", "isolateModules") ||
    !isGlobalJest(path)
  ) {
    return null;
  }
  const callback = call.arguments[0];
  if (
    callback?.type !== "ArrowFunctionExpression" ||
    callback.async === true ||
    callback.generator === true ||
    (callback.params ?? []).length !== 0 ||
    callback.body?.type !== "BlockStatement" ||
    !isolateHelperCallbackConvertible(callback.body)
  ) {
    return null;
  }
  return {
    path,
    statement,
    callback,
    callbackBody: callback.body,
    testCallback: null,
    declaredNames: isolateDeclaredNames(callback.body),
  };
}

function topLevelIsolateHelpers(
  root: core.Collection,
): IsolateHelperCandidate[] {
  const program = root.nodes()[0]?.program;
  const helpers: {
    fn: any;
    id: any;
    name: string;
    exported: boolean;
  }[] = [];
  for (const statement of program?.body ?? []) {
    const exported = statement?.type === "ExportNamedDeclaration";
    const target = exported ? statement.declaration : statement;
    if (
      target?.type === "FunctionDeclaration" &&
      target.id?.type === "Identifier" &&
      target.body?.type === "BlockStatement" &&
      target.generator !== true
    ) {
      helpers.push({
        fn: target,
        id: target.id,
        name: target.id.name,
        exported,
      });
    }
    if (
      target?.type === "VariableDeclaration" &&
      target.kind === "const" &&
      target.declarations?.length === 1 &&
      target.declarations[0]?.id?.type === "Identifier" &&
      ["ArrowFunctionExpression", "FunctionExpression"].includes(
        target.declarations[0].init?.type,
      ) &&
      target.declarations[0].init.body?.type === "BlockStatement" &&
      target.declarations[0].init.generator !== true
    ) {
      helpers.push({
        fn: target.declarations[0].init,
        id: target.declarations[0].id,
        name: target.declarations[0].id.name,
        exported,
      });
    }
  }
  const out: IsolateHelperCandidate[] = [];
  for (const helper of helpers) {
    if (helper.exported) continue;
    const statements: IsolateCandidate[] = [];
    root.find(j.ExpressionStatement).forEach((path: any) => {
      if (path.parent?.node !== helper.fn.body) return;
      const candidate = isolateHelperStatement(path);
      if (candidate !== null) statements.push(candidate);
    });
    if (statements.length === 0) continue;
    const calls: any[] = [];
    const testCallbacks: any[] = [];
    const identifierPaths = root
      .find(j.Identifier, { name: helper.name })
      .paths() as any[];
    let bindingScope: any = null;
    for (const path of identifierPaths) {
      if (path.node === helper.id) {
        bindingScope = path.scope?.lookup(helper.name) ?? null;
        break;
      }
    }
    let valid: boolean = true;
    for (const path of identifierPaths) {
      if (!valid || path.node === helper.id) continue;
      if (isolateNonReferenceIdentifier(path)) continue;
      const parent = path.parent?.node;
      if (
        parent?.type !== "CallExpression" ||
        parent.callee !== path.node ||
        path.scope?.lookup(helper.name) == null ||
        path.scope.lookup(helper.name) !== bindingScope
      ) {
        valid = false;
        continue;
      }
      const testCallback = isolateTestOrHookCallback(path);
      if (testCallback === null) {
        valid = false;
        continue;
      }
      calls.push(path.parent);
      if (!testCallbacks.includes(testCallback))
        testCallbacks.push(testCallback);
    }
    if (!valid || calls.length === 0) continue;
    out.push({
      fn: helper.fn,
      name: helper.name,
      statements,
      calls,
      testCallbacks,
    });
  }
  return out;
}

function wrapIsolateHelperType(fn: any): void {
  const annotation = fn.returnType;
  const current = annotation?.typeAnnotation;
  if (annotation?.type !== "TSTypeAnnotation" || current == null) return;
  annotation.typeAnnotation = {
    type: "TSTypeReference",
    typeName: identifier("Promise"),
    typeParameters: {
      type: "TSTypeParameterInstantiation",
      params: [current],
    },
  };
}

function wrapCallPathInAwait(path: any): void {
  if (path.parent?.node?.type === "AwaitExpression") return;
  const replacement = {
    type: "AwaitExpression",
    argument: path.node,
  } as any;
  transferComments(path.node, replacement);
  path.replace(replacement);
}

function typeofImportTypeParameter(specifierNode: any): any {
  return {
    type: "TSTypeParameterInstantiation",
    params: [
      {
        type: "TSTypeQuery",
        exprName: {
          type: "TSImportType",
          argument: cloneAst(specifierNode, true),
          options: null,
          typeParameters: null,
          qualifier: null,
        },
        typeParameters: null,
      },
    ],
  };
}

function isolateWriteCount(fn: any, name: string): number {
  let count = 0;
  eachAstNode(fn, (node: any) => {
    if (
      node.type === "AssignmentExpression" &&
      isolateIdentifierAppears(node.left, new Set([name]), null)
    ) {
      count += 1;
    }
    if (
      ["ForInStatement", "ForOfStatement"].includes(node.type) &&
      node.left?.type !== "VariableDeclaration" &&
      isolateIdentifierAppears(node.left, new Set([name]), null)
    ) {
      count += 1;
    }
    if (
      node.type === "UpdateExpression" &&
      node.argument?.type === "Identifier" &&
      node.argument.name === name
    ) {
      count += 1;
    }
  });
  return count;
}

function isolateConstDeclaratorId(name: string, typeAnnotation: any): any {
  const id = identifier(name);
  if (typeAnnotation != null) {
    id.typeAnnotation = cloneAst(typeAnnotation, true);
  }
  return id;
}

function collapseIsolateSingleAssignmentLets(
  candidate: IsolateHelperCandidate,
  isolated: IsolateCandidate,
): void {
  const body = candidate.fn.body?.body;
  if (!Array.isArray(body)) return;
  for (
    let statementIndex = 0;
    statementIndex < isolated.callbackBody.body.length;
    statementIndex += 1
  ) {
    const isolateIndex = body.indexOf(isolated.statement);
    if (isolateIndex === -1) return;
    const statement = isolated.callbackBody.body[statementIndex];
    const assignment = statement?.expression;
    if (
      statement?.type !== "ExpressionStatement" ||
      assignment?.type !== "AssignmentExpression" ||
      assignment.operator !== "=" ||
      assignment.left?.type !== "Identifier"
    ) {
      continue;
    }
    const name = assignment.left.name;
    if (isolateWriteCount(candidate.fn, name) !== 1) continue;
    const declarationIndex = body.findIndex(
      (part: any) =>
        part?.type === "VariableDeclaration" &&
        part.kind === "let" &&
        part.declarations?.length === 1 &&
        part.declarations[0]?.id?.type === "Identifier" &&
        part.declarations[0].id.name === name &&
        part.declarations[0].init == null,
    );
    if (
      declarationIndex === -1 ||
      declarationIndex >= isolateIndex ||
      isolateIdentifierAppears(assignment.right, new Set([name]), null)
    ) {
      continue;
    }
    const declaration = body[declarationIndex];
    const names = new Set([name]);
    const usedBeforeIsolate = body
      .slice(0, isolateIndex)
      .some(
        (part: any) =>
          part !== declaration && isolateIdentifierAppears(part, names, null),
      );
    const usedBeforeAssignment = isolated.callbackBody.body
      .slice(0, statementIndex)
      .some((part: any) => isolateIdentifierAppears(part, names, null));
    if (usedBeforeIsolate || usedBeforeAssignment) continue;
    const declarator = declaration.declarations[0];
    const constId = isolateConstDeclaratorId(
      name,
      declarator.id.typeAnnotation,
    );
    const constDeclarator = j.variableDeclarator(
      constId,
      assignment.right,
    ) as any;
    transferComments(declarator, constDeclarator);
    const constDeclaration = j.variableDeclaration("const", [
      constDeclarator,
    ]) as any;
    transferComments(declaration, constDeclaration);
    transferComments(statement, constDeclaration);
    isolated.callbackBody.body[statementIndex] = constDeclaration;
    body.splice(declarationIndex, 1);
  }
}

function rewriteIsolateHelperLoads(
  root: core.Collection,
  bodies: readonly any[],
  ctx: TransformContext,
): void {
  const paths: any[] = [];
  root.find(j.CallExpression).forEach((path: any) => {
    if (!isolateInsideAnyNode(path, bodies)) return;
    if (
      isMember(path.node.callee, "jest", "requireActual") ||
      isIdentifier(path.node.callee, "require")
    ) {
      paths.push(path);
    }
  });
  for (const path of paths) {
    if (isMember(path.node.callee, "jest", "requireActual")) {
      path.node.callee = member("vi", "importActual");
      path.node.typeParameters = typeofImportTypeParameter(
        path.node.arguments[0],
      );
      delete path.node.typeArguments;
      ctx.typedIsolateHelperImportActuals = true;
    } else {
      path.node.callee = { type: "Import" };
    }
    wrapCallPathInAwait(path);
  }
}

function convertIsolateHelper(
  candidate: IsolateHelperCandidate,
  ctx: TransformContext,
): void {
  for (const isolated of candidate.statements) {
    const resetStatement = j.expressionStatement(
      j.callExpression(member("vi", "resetModules"), []),
    );
    transferComments(isolated.statement, resetStatement);
    collapseIsolateSingleAssignmentLets(candidate, isolated);
    const statements = [resetStatement, ...isolated.callbackBody.body];
    const body = candidate.fn.body.body;
    const index = body.indexOf(isolated.statement);
    if (index === -1) continue;
    const nameAppearsElsewhere = isolateIdentifierAppears(
      candidate.fn,
      isolated.declaredNames,
      isolated.statement,
    );
    body.splice(
      index,
      1,
      ...(nameAppearsElsewhere ? [j.blockStatement(statements)] : statements),
    );
  }
  candidate.fn.async = true;
  wrapIsolateHelperType(candidate.fn);
  for (const callPath of candidate.calls) wrapCallPathInAwait(callPath);
  for (const callback of candidate.testCallbacks) callback.async = true;
  ctx.pattern = true;
}

export function rewriteIsolateModulesBlocks(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const mockedSpecifiers = new Set<string>();
  root.find(j.CallExpression).forEach((path: any) => {
    const callee = path.node.callee;
    if (
      callee?.type === "MemberExpression" &&
      ["jest", "vi"].includes(callee.object?.name) &&
      callee.property?.name === "mock"
    ) {
      const specifier = staticStringLiteral(path.node.arguments?.[0]);
      if (specifier !== null) mockedSpecifiers.add(specifier);
    }
  });
  const candidates: IsolateCandidate[] = [];
  root.find(j.ExpressionStatement).forEach((path: any) => {
    const candidate = validateIsolateStatement(path, root, mockedSpecifiers);
    if (candidate !== null) candidates.push(candidate);
  });
  const helperCandidates = topLevelIsolateHelpers(root);
  if (candidates.length === 0 && helperCandidates.length === 0) return;
  const helperIsolateBodies = helperCandidates.flatMap(
    (candidate) => candidate.statements,
  );
  if (!isolateFileLevelClean(root, [...candidates, ...helperIsolateBodies])) {
    ctx.blocked.push(
      "isolateModules conversion needs every dynamic module load in the file to be inside an isolateModules block",
    );
    return;
  }
  for (const helper of helperCandidates) {
    rewriteIsolateHelperLoads(
      root,
      helper.statements.map((statement) => statement.callbackBody),
      ctx,
    );
    convertIsolateHelper(helper, ctx);
  }
  for (const candidate of candidates) {
    const resetStatement = j.expressionStatement(
      j.callExpression(member("vi", "resetModules"), []),
    );
    transferComments(candidate.statement, resetStatement);
    const statements = [resetStatement, ...candidate.callbackBody.body];
    const body = candidate.path.parent.node.body;
    const index = body.indexOf(candidate.statement);
    if (index === -1) continue;
    const nameAppearsElsewhere = isolateIdentifierAppears(
      candidate.testCallback,
      candidate.declaredNames,
      candidate.statement,
    );
    if (!nameAppearsElsewhere) {
      body.splice(index, 1, ...statements);
    } else {
      body.splice(index, 1, j.blockStatement(statements));
    }
    ctx.pattern = true;
  }
}
