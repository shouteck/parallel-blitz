/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import type { ModuleSpecifierResolver } from "../module-specifier-resolution.js";
import {
  CONSTRUCTOR_FUNCTION_SENTINEL,
  identifier,
  isIdentifier,
  isMember,
  j,
  literal,
  member,
  memberPropertyName,
  nearestEnclosingFunction,
  stringLiteralValue,
  transferComments,
  type TransformContext,
} from "./shared.js";

const SIMPLE_IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

function automockedImportBinding(
  path: any,
  name: string,
  automocked: ReadonlyMap<string, string | null>,
  filePath: string,
  resolveModuleSpecifier?: ModuleSpecifierResolver,
): boolean {
  const bindings = path.scope?.lookup(name)?.getBindings?.()[name];
  if (bindings?.length !== 1) return false;
  const binding = bindings[0];
  const specifier = binding.parentPath?.node;
  if (
    ![
      "ImportSpecifier",
      "ImportDefaultSpecifier",
      "ImportNamespaceSpecifier",
    ].includes(specifier?.type) ||
    specifier.importKind === "type"
  ) {
    return false;
  }
  const declaration = binding.parentPath?.parentPath?.node;
  const source = declaration?.source?.value;
  if (
    declaration?.type !== "ImportDeclaration" ||
    declaration.importKind === "type" ||
    typeof source !== "string"
  ) {
    return false;
  }
  let resolvedSource: string | null | undefined;
  for (const [specifier, resolvedSpecifier] of automocked) {
    if (source === specifier) return true;
    if (resolveModuleSpecifier === undefined || resolvedSpecifier === null) {
      continue;
    }
    if (resolvedSource === undefined) {
      resolvedSource = resolveModuleSpecifier(filePath, source);
    }
    if (resolvedSource !== null && resolvedSource === resolvedSpecifier) {
      return true;
    }
  }
  return false;
}

function automockedSpyObject(
  path: any,
  node: any,
  automocked: ReadonlyMap<string, string | null>,
  filePath: string,
  resolveModuleSpecifier?: ModuleSpecifierResolver,
): boolean {
  if (isIdentifier(node)) {
    return automockedImportBinding(
      path,
      node.name,
      automocked,
      filePath,
      resolveModuleSpecifier,
    );
  }
  return (
    node?.type === "MemberExpression" &&
    node.computed !== true &&
    isIdentifier(node.property, "prototype") &&
    isIdentifier(node.object) &&
    automockedImportBinding(
      path,
      node.object.name,
      automocked,
      filePath,
      resolveModuleSpecifier,
    )
  );
}

function mockChainRoot(node: any, stop: any): any {
  let current = node;
  for (;;) {
    if (current === stop) return current;
    if (
      [
        "TSAsExpression",
        "TSTypeAssertion",
        "TSNonNullExpression",
        "ParenthesizedExpression",
      ].includes(current?.type)
    ) {
      current = current.expression;
      continue;
    }
    if (
      ["CallExpression", "OptionalCallExpression"].includes(current?.type) &&
      ["MemberExpression", "OptionalMemberExpression"].includes(
        current.callee?.type,
      )
    ) {
      current = current.callee.object;
      continue;
    }
    if (
      ["MemberExpression", "OptionalMemberExpression"].includes(current?.type)
    ) {
      current = current.object;
      continue;
    }
    return current;
  }
}

function mockRestoreCall(node: any): boolean {
  return (
    ["CallExpression", "OptionalCallExpression"].includes(node?.type) &&
    ["MemberExpression", "OptionalMemberExpression"].includes(
      node.callee?.type,
    ) &&
    node.callee.computed !== true &&
    isIdentifier(node.callee.property, "mockRestore")
  );
}

function spyResultMockRestored(root: core.Collection, spyCall: any): boolean {
  const resultNames = new Set<string>();
  root.find(j.VariableDeclarator).forEach((path: any) => {
    if (
      isIdentifier(path.node.id) &&
      mockChainRoot(path.node.init, spyCall) === spyCall
    ) {
      resultNames.add(path.node.id.name);
    }
  });
  root.find(j.AssignmentExpression).forEach((path: any) => {
    if (
      isIdentifier(path.node.left) &&
      path.node.operator === "=" &&
      mockChainRoot(path.node.right, spyCall) === spyCall
    ) {
      resultNames.add(path.node.left.name);
    }
  });
  return root.find(j.CallExpression).some((path: any) => {
    const node = path.node;
    if (!mockRestoreCall(node)) return false;
    const receiver = mockChainRoot(node.callee.object, spyCall);
    return (
      receiver === spyCall ||
      (isIdentifier(receiver) && resultNames.has(receiver.name))
    );
  });
}

export function rewriteAutomockedSpyOn(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const program = root.nodes()[0]?.program;
  if (program === undefined) return;
  const automocked = new Map<string, string | null>();
  for (const statement of program.body ?? []) {
    if (statement?.type !== "ExpressionStatement") continue;
    const specifier = bareAutomockSpecifier(statement.expression);
    if (specifier !== null && !automocked.has(specifier)) {
      automocked.set(
        specifier,
        ctx.resolveModuleSpecifier?.(ctx.filePath, specifier) ?? null,
      );
    }
  }
  if (automocked.size === 0) return;
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (
      !(
        isMember(node.callee, "jest", "spyOn") ||
        isMember(node.callee, "vi", "spyOn")
      ) ||
      node.arguments?.length !== 2 ||
      node.typeParameters != null ||
      node.typeArguments != null
    ) {
      return;
    }
    const method = stringLiteralValue(node.arguments[1]);
    if (
      method === null ||
      !automockedSpyObject(
        path,
        node.arguments[0],
        automocked,
        ctx.filePath,
        ctx.resolveModuleSpecifier,
      ) ||
      spyResultMockRestored(root, node)
    ) {
      return;
    }
    const target = node.arguments[0];
    const validIdentifier = SIMPLE_IDENTIFIER_PATTERN.test(method);
    const access = j.memberExpression(
      target,
      validIdentifier ? identifier(method) : literal(method),
      !validIdentifier,
    );
    transferComments(node.arguments[1], access);
    const object = identifier("vi");
    const property = identifier("mocked");
    transferComments(node.callee.object, object);
    transferComments(node.callee.property, property);
    node.callee = j.memberExpression(object, property);
    node.arguments = [access];
    ctx.pattern = true;
  });
}

export function rewriteNestedUnmock(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (!isMember(node.callee, "vi", "unmock")) return;
    if (nearestEnclosingFunction(path) === null) return;
    const property = identifier("doUnmock");
    transferComments(node.callee.property, property);
    node.callee.property = property;
    ctx.pattern = true;
  });
}

const MOCK_INSTANCE_CHAIN_METHODS = new Set([
  "mockReset",
  "mockClear",
  "mockRestore",
  "mockImplementation",
  "mockImplementationOnce",
  "mockReturnValue",
  "mockReturnValueOnce",
  "mockResolvedValue",
  "mockResolvedValueOnce",
  "mockRejectedValue",
  "mockRejectedValueOnce",
  "mockName",
  "mockReturnThis",
]);

function sourceIndentUnit(source: string): string {
  const lines = source.split("\n");
  if (lines.some((line) => /^\t+\S/.test(line))) return "\t";
  const widths = new Map<number, number>();
  let previous = 0;
  for (const line of lines) {
    if (line.trim() === "") continue;
    const indent = /^ */.exec(line)?.[0].length ?? 0;
    const diff = Math.abs(indent - previous);
    if (diff > 0) widths.set(diff, (widths.get(diff) ?? 0) + 1);
    previous = indent;
  }
  let unit = 2;
  let count = 0;
  for (const [width, occurrences] of widths) {
    if (occurrences > count) {
      unit = width;
      count = occurrences;
    }
  }
  return " ".repeat(unit);
}

export function rewriteConciseMockReturningHooks(
  root: core.Collection,
  ctx: TransformContext,
  source: string,
): void {
  const lines = source.split("\n");
  const indentUnit = sourceIndentUnit(source);
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (
      !(
        isIdentifier(node.callee, "beforeEach") ||
        isIdentifier(node.callee, "beforeAll")
      ) ||
      node.arguments.length !== 1
    ) {
      return;
    }
    const arrow = node.arguments[0];
    if (
      arrow?.type !== "ArrowFunctionExpression" ||
      arrow.async === true ||
      arrow.body?.type !== "CallExpression"
    ) {
      return;
    }
    const method = memberPropertyName(arrow.body.callee);
    if (method === null || !MOCK_INSTANCE_CHAIN_METHODS.has(method)) return;
    const hookLineNumber = node.callee.loc?.start.line ?? 1;
    const hookLine = lines[hookLineNumber - 1] ?? "";
    const baseIndent = /^[ \t]*/.exec(hookLine)?.[0] ?? "";
    const marker = `__parallelBlitzHookMockReturn${String(ctx.hookMockReturnBlocks.length)}`;
    ctx.hookMockReturnBlocks.push({
      marker,
      baseIndent,
      childIndent: baseIndent + indentUnit,
      line: hookLineNumber,
    });
    const statement = {
      type: "ExpressionStatement",
      expression: arrow.body,
    } as any;
    transferComments(arrow.body, statement);
    arrow.body = {
      type: "BlockStatement",
      body: [
        {
          type: "ExpressionStatement",
          expression: literal(marker),
        },
        statement,
      ],
    };
    ctx.pattern = true;
  });
}

export function rewriteMockResetImplementations(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const hasMockReset = root
    .find(j.CallExpression)
    .some(
      (path: any) =>
        path.node.callee?.type === "MemberExpression" &&
        isIdentifier(path.node.callee.property, "mockReset"),
    );
  if (!hasMockReset) return;
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    const implementation = node.arguments?.[0];
    if (
      isMember(node.callee, "vi", "fn") &&
      node.arguments.length === 1 &&
      ["ArrowFunctionExpression", "FunctionExpression"].includes(
        implementation?.type,
      )
    ) {
      node.arguments = [];
      ctx.pattern = true;
      path.replace({
        type: "CallExpression",
        callee: {
          type: "MemberExpression",
          object: node,
          property: identifier("mockImplementation"),
          computed: false,
        },
        arguments: [implementation],
      } as any);
    }
  });
}

export function rewriteEmptyImplementations(root: core.Collection): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (
      node.arguments.length === 0 &&
      node.callee?.type === "MemberExpression" &&
      isIdentifier(node.callee.property) &&
      ["mockImplementation", "mockImplementationOnce"].includes(
        node.callee.property.name,
      )
    ) {
      node.arguments = [
        {
          type: "ArrowFunctionExpression",
          params: [],
          body: { type: "BlockStatement", body: [] },
          async: false,
          generator: false,
          expression: false,
        },
      ];
    }
  });
}

function propertyKeyName(key: any): string | null {
  if (isIdentifier(key) && typeof key.name === "string") {
    return key.name as string;
  }
  return typeof key?.value === "string" ? (key.value as string) : null;
}

function constructorMockTargetName(path: any): string | null {
  const node = path.node;
  const parent = path.parent?.node;
  if (
    ["ObjectProperty", "Property"].includes(parent?.type) &&
    parent.value === node
  ) {
    const name = propertyKeyName(parent.key);
    return name !== null && /^[A-Z]/.test(name) ? name : null;
  }
  if (
    parent?.type === "VariableDeclarator" &&
    parent.init === node &&
    isIdentifier(parent.id) &&
    /^(?:mock[A-Z]|[A-Z])/.test(parent.id.name)
  ) {
    return typeof parent.id.name === "string"
      ? (parent.id.name as string)
      : null;
  }
  return null;
}

function mockImplementationArrow(node: any): any {
  if (
    node?.type === "CallExpression" &&
    isMember(node.callee, "vi", "fn") &&
    node.arguments?.length === 1 &&
    node.arguments[0]?.type === "ArrowFunctionExpression"
  ) {
    return node.arguments[0];
  }
  if (
    node?.type === "CallExpression" &&
    node.callee?.type === "MemberExpression" &&
    isIdentifier(node.callee.property) &&
    ["mockImplementation", "mockImplementationOnce"].includes(
      node.callee.property.name,
    ) &&
    node.arguments?.length === 1 &&
    node.arguments[0]?.type === "ArrowFunctionExpression" &&
    node.callee.object !== undefined
  ) {
    return node.arguments[0];
  }
  return null;
}

function insideNestedRegularFunction(path: any, boundary: any): boolean {
  let current = path.parent;
  while (current != null && current.node !== boundary) {
    if (
      [
        "FunctionExpression",
        "FunctionDeclaration",
        "ObjectMethod",
        "ClassMethod",
        "ClassPrivateMethod",
      ].includes(current.node?.type)
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function arrowIsConstructorSafe(arrow: any): boolean {
  if (arrow.async === true) {
    return false;
  }
  let unsafe = false;
  const markUnsafe = (path: any) => {
    if (!insideNestedRegularFunction(path, arrow)) {
      unsafe = true;
    }
  };
  j(arrow).find(j.ThisExpression).forEach(markUnsafe);
  j(arrow).find(j.Super).forEach(markUnsafe);
  j(arrow)
    .find(j.MetaProperty)
    .forEach((path: any) => {
      if (
        isIdentifier(path.node.meta, "new") &&
        isIdentifier(path.node.property, "target")
      ) {
        markUnsafe(path);
      }
    });
  j(arrow)
    .find(j.Identifier)
    .forEach((path: any) => {
      if (path.node.name === "arguments") {
        markUnsafe(path);
      }
    });
  return !unsafe;
}

function copyReprintDefaults(node: any, original: any): void {
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "original") continue;
    if (
      !Object.prototype.hasOwnProperty.call(original, key) &&
      (node[key] === null || node[key] === false)
    ) {
      original[key] = node[key];
    }
  }
  if (
    !Object.prototype.hasOwnProperty.call(node, "extra") &&
    Object.prototype.hasOwnProperty.call(original, "extra")
  ) {
    delete original.extra;
  }
}

function alignReprintDefaults(node: any): void {
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) alignReprintDefaults(child);
    return;
  }
  if (
    typeof node.type === "string" &&
    node.original !== null &&
    typeof node.original === "object"
  ) {
    copyReprintDefaults(node, node.original);
  }
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "original") continue;
    const value = node[key];
    if (value !== null && typeof value === "object") {
      alignReprintDefaults(value);
    }
  }
}

function constructorFunctionFromArrow(arrow: any): any {
  if (
    arrow.body?.type === "ObjectExpression" &&
    arrow.body.extra !== undefined
  ) {
    delete arrow.body.extra;
  }
  if (
    arrow.body?.type === "ObjectExpression" &&
    arrow.body.loc !== undefined &&
    arrow.body.loc.start.line !== arrow.body.loc.end.line
  ) {
    alignReprintDefaults(arrow.body);
  }
  const body = {
    type: "BlockStatement",
    body:
      arrow.body?.type === "BlockStatement"
        ? arrow.body.body
        : [{ type: "ReturnStatement", argument: arrow.body }],
  };
  const replacement = {
    type: "FunctionExpression",
    id: identifier(CONSTRUCTOR_FUNCTION_SENTINEL),
    generator: false,
    async: false,
    params: arrow.params,
    body,
    returnType: arrow.returnType,
    typeParameters: arrow.typeParameters,
  } as any;
  transferComments(arrow, replacement);
  return replacement;
}

function unwrapMockReceiver(node: any): any {
  let current = node;
  for (;;) {
    if (
      [
        "TSAsExpression",
        "TSNonNullExpression",
        "ParenthesizedExpression",
      ].includes(current?.type)
    ) {
      current = current.expression;
      continue;
    }
    if (
      current?.type === "CallExpression" &&
      isMember(current.callee, "vi", "mocked") &&
      current.arguments?.length === 1
    ) {
      current = current.arguments[0];
      continue;
    }
    return current;
  }
}

function lowercaseFunctionSpyCall(node: any): boolean {
  if (
    node?.type !== "CallExpression" ||
    !(
      isMember(node.callee, "jest", "spyOn") ||
      isMember(node.callee, "vi", "spyOn")
    ) ||
    (node.arguments ?? []).length !== 2
  ) {
    return false;
  }
  const methodName = node.arguments[1];
  return (
    ["Literal", "StringLiteral"].includes(methodName?.type) &&
    typeof methodName.value === "string" &&
    /^[a-z]/.test(methodName.value)
  );
}

function lowercaseFunctionSpyReceivers(root: core.Collection): Set<string> {
  const bindingCounts = new Map<string, number>();
  root.find(j.VariableDeclarator).forEach((path: any) => {
    if (!isIdentifier(path.node.id)) return;
    const name = path.node.id.name as string;
    bindingCounts.set(name, (bindingCounts.get(name) ?? 0) + 1);
  });
  const receivers = new Set<string>();
  root.find(j.VariableDeclarator).forEach((path: any) => {
    if (
      !isIdentifier(path.node.id) ||
      bindingCounts.get(path.node.id.name) !== 1 ||
      path.parent?.node?.type !== "VariableDeclaration" ||
      path.parent.node.kind !== "const" ||
      !lowercaseFunctionSpyCall(path.node.init)
    ) {
      return;
    }
    receivers.add(path.node.id.name as string);
  });
  root.find(j.AssignmentExpression).forEach((path: any) => {
    if (isIdentifier(path.node.left)) {
      receivers.delete(path.node.left.name as string);
    }
  });
  root.find(j.UpdateExpression).forEach((path: any) => {
    if (isIdentifier(path.node.argument)) {
      receivers.delete(path.node.argument.name as string);
    }
  });
  return receivers;
}

function constructorReceiverName(
  path: any,
  lowercaseSpyReceivers: ReadonlySet<string>,
): string | null {
  const node = path.node;
  if (
    node?.type !== "CallExpression" ||
    node.callee?.type !== "MemberExpression" ||
    !isIdentifier(node.callee.property) ||
    !["mockImplementation", "mockImplementationOnce"].includes(
      node.callee.property.name,
    )
  ) {
    return null;
  }
  const receiver = unwrapMockReceiver(node.callee.object);
  if (
    receiver?.type === "CallExpression" &&
    (isMember(receiver.callee, "jest", "spyOn") ||
      isMember(receiver.callee, "vi", "spyOn")) &&
    receiver.arguments?.length === 2 &&
    isIdentifier(receiver.arguments[0], "global") &&
    ["Literal", "StringLiteral"].includes(receiver.arguments[1]?.type) &&
    typeof receiver.arguments[1].value === "string" &&
    /^[A-Z]/.test(receiver.arguments[1].value)
  ) {
    return receiver.arguments[1].value;
  }
  if (
    receiver?.type === "CallExpression" &&
    (isMember(receiver.callee, "jest", "spyOn") ||
      isMember(receiver.callee, "vi", "spyOn")) &&
    receiver.arguments?.length === 2 &&
    isIdentifier(receiver.arguments[0], "globalThis") &&
    ["Literal", "StringLiteral"].includes(receiver.arguments[1]?.type) &&
    typeof receiver.arguments[1].value === "string" &&
    /^[A-Z]/.test(receiver.arguments[1].value)
  ) {
    return receiver.arguments[1].value;
  }
  if (isIdentifier(receiver) && lowercaseSpyReceivers.has(receiver.name)) {
    const bindings = path.scope?.lookup(receiver.name)?.getBindings?.()[
      receiver.name
    ];
    const binding = bindings?.length === 1 ? bindings[0] : undefined;
    const declarator = binding?.parent?.node;
    const declaration = binding?.parentPath?.parentPath?.node;
    if (
      declarator?.type === "VariableDeclarator" &&
      declaration?.type === "VariableDeclaration" &&
      declaration.kind === "const" &&
      lowercaseFunctionSpyCall(declarator.init)
    ) {
      return null;
    }
  }
  const name = isIdentifier(receiver)
    ? receiver.name
    : receiver?.type === "MemberExpression" && isIdentifier(receiver.property)
      ? receiver.property.name
      : null;
  return typeof name === "string" && /^(?:mock)?[A-Z]/.test(name) ? name : null;
}

function objectLiteralReturnedBy(arrow: any): boolean {
  if (arrow?.body?.type === "ObjectExpression") return true;
  if (arrow?.body?.type !== "BlockStatement") return false;
  const statement = arrow.body.body[0];
  return (
    arrow.body.body.length === 1 &&
    statement?.type === "ReturnStatement" &&
    statement.argument?.type === "ObjectExpression"
  );
}

function outerViFactoryArrow(path: any): any {
  const current = path.parent;
  if (current?.node?.type === "ArrowFunctionExpression") {
    return current.node;
  }
  if (
    current?.node?.type === "ReturnStatement" &&
    current.parent?.node?.type === "BlockStatement" &&
    current.parent.node.body.length === 1 &&
    current.parent.parent?.node?.type === "ArrowFunctionExpression"
  ) {
    return current.parent.parent.node;
  }
  return null;
}

function isNestedConstructorFactory(path: any, arrow: any): boolean {
  if (!objectLiteralReturnedBy(arrow)) return false;
  const outerArrow = outerViFactoryArrow(path);
  if (outerArrow?.type !== "ArrowFunctionExpression") return false;
  let owner = path.parent;
  while (
    owner != null &&
    !(
      owner.node?.type === "CallExpression" &&
      isMember(owner.node.callee, "vi", "fn") &&
      owner.node.arguments?.[0] === outerArrow
    )
  ) {
    owner = owner.parent;
  }
  return owner != null;
}

function isDirectViFnMock(node: any): boolean {
  return (
    node?.type === "CallExpression" &&
    (isMember(node.callee, "vi", "fn") ||
      (node.callee?.type === "MemberExpression" &&
        node.callee.object?.type === "CallExpression" &&
        isMember(node.callee.object.callee, "vi", "fn") &&
        (node.callee.object.arguments ?? []).length === 0))
  );
}

export function rewriteConstructorMocks(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const lowercaseSpyReceivers = lowercaseFunctionSpyReceivers(root);
  root.find(j.CallExpression).forEach((path: any) => {
    const arrow = mockImplementationArrow(path.node);
    const defaultObjectFactory =
      arrow !== null &&
      isDirectViFnMock(path.node) &&
      objectLiteralReturnedBy(arrow) &&
      ["ObjectProperty", "Property"].includes(path.parent?.node?.type) &&
      path.parent.node.value === path.node &&
      propertyKeyName(path.parent.node.key) === "default";
    if (
      arrow === null ||
      ((!isDirectViFnMock(path.node) ||
        constructorMockTargetName(path) === null) &&
        constructorReceiverName(path, lowercaseSpyReceivers) === null &&
        !defaultObjectFactory &&
        !(
          isDirectViFnMock(path.node) && isNestedConstructorFactory(path, arrow)
        )) ||
      !arrowIsConstructorSafe(arrow)
    ) {
      return;
    }
    path.node.arguments[0] = constructorFunctionFromArrow(arrow);
    ctx.pattern = true;
  });
}

function unwrapTypeWrapper(node: any): any {
  let current = node;
  while (
    ["TSAsExpression", "TSTypeAssertion", "ParenthesizedExpression"].includes(
      current?.type,
    )
  ) {
    current = current.expression;
  }
  return current;
}

function isNavigatorAssignment(node: any): boolean {
  if (node?.type !== "AssignmentExpression" || node.operator !== "=") {
    return false;
  }
  const left = node.left;
  if (
    left?.type !== "MemberExpression" ||
    left.computed === true ||
    !isIdentifier(left.property, "navigator")
  ) {
    return false;
  }
  const object = unwrapTypeWrapper(left.object);
  return isIdentifier(object, "global") || isIdentifier(object, "globalThis");
}

function bareAutomockSpecifier(node: any): string | null {
  const callee = node?.callee;
  if (
    node?.type !== "CallExpression" ||
    callee?.type !== "MemberExpression" ||
    !["jest", "vi"].includes(callee.object?.name) ||
    callee.property?.name !== "mock" ||
    callee.computed === true ||
    node.arguments?.length !== 1
  ) {
    return null;
  }
  const specifier = node.arguments[0];
  return ["Literal", "StringLiteral"].includes(specifier?.type) &&
    typeof specifier.value === "string"
    ? specifier.value
    : null;
}

function bareMockFnCall(node: any): boolean {
  const callee = node?.callee;
  return (
    node?.type === "CallExpression" &&
    node.arguments?.length === 0 &&
    callee?.type === "MemberExpression" &&
    ["jest", "vi"].includes(callee.object?.name) &&
    callee.property?.name === "fn" &&
    callee.computed !== true
  );
}

function exactAutomockBindingUse(node: any, binding: string): boolean {
  if (
    node?.type === "CallExpression" &&
    node.arguments?.length === 1 &&
    node.callee?.type === "MemberExpression" &&
    ["jest", "vi"].includes(node.callee.object?.name) &&
    node.callee.property?.name === "mocked" &&
    node.callee.computed !== true
  ) {
    return isIdentifier(unwrapTypeWrapper(node.arguments[0]), binding);
  }
  return isIdentifier(unwrapTypeWrapper(node), binding);
}

function variableOnlyAssignedBinding(
  root: core.Collection,
  name: string,
  binding: string,
): boolean {
  let declared = false;
  let assignments = 0;
  let invalid = 0;
  for (const path of root.find(j.VariableDeclarator).paths() as any[]) {
    const node = path.node;
    if (!isIdentifier(node.id, name)) continue;
    declared = true;
    if (node.init !== null && node.init !== undefined) {
      assignments += 1;
      if (!exactAutomockBindingUse(node.init, binding)) invalid += 1;
    }
  }
  for (const path of root.find(j.AssignmentExpression).paths() as any[]) {
    const node = path.node;
    if (!isIdentifier(node.left, name)) continue;
    assignments += 1;
    if (
      node.operator !== "=" ||
      !exactAutomockBindingUse(node.right, binding)
    ) {
      invalid += 1;
    }
  }
  for (const path of root.find(j.UpdateExpression).paths() as any[]) {
    if (isIdentifier(path.node.argument, name)) invalid += 1;
  }
  return declared && assignments > 0 && invalid === 0;
}

export function rewriteAutomockReassignments(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const program = root.nodes()[0]?.program;
  if (program === undefined) return;
  const automocked = new Set<string>();
  for (const statement of program.body ?? []) {
    if (statement?.type !== "ExpressionStatement") continue;
    const specifier = bareAutomockSpecifier(statement.expression);
    if (specifier !== null) automocked.add(specifier);
  }
  if (automocked.size === 0) return;
  const bindings = new Map<string, string>();
  root.find(j.ImportDeclaration).forEach((path: any) => {
    const source = path.node.source?.value;
    if (
      path.node.importKind === "type" ||
      typeof source !== "string" ||
      !automocked.has(source)
    ) {
      return;
    }
    for (const specifier of path.node.specifiers ?? []) {
      if (
        ["ImportDefaultSpecifier", "ImportNamespaceSpecifier"].includes(
          specifier.type,
        ) &&
        isIdentifier(specifier.local)
      ) {
        bindings.set(specifier.local.name, source);
      }
    }
  });
  if (bindings.size === 0) return;
  const resolvesToAutomock = (name: string): boolean => {
    if (bindings.has(name)) return true;
    for (const binding of bindings.keys()) {
      if (variableOnlyAssignedBinding(root, name, binding)) return true;
    }
    return false;
  };
  root.find(j.ExpressionStatement).forEach((path: any) => {
    const statement = path.node;
    const assignment = statement.expression;
    const left = assignment?.left;
    if (
      assignment?.type !== "AssignmentExpression" ||
      assignment.operator !== "=" ||
      !bareMockFnCall(assignment.right) ||
      left?.type !== "MemberExpression" ||
      left.computed === true ||
      left.property?.type !== "Identifier" ||
      !isIdentifier(left.object) ||
      !resolvesToAutomock(left.object.name)
    ) {
      return;
    }
    const replacement = j.callExpression(
      j.memberExpression(left, identifier("mockReset")),
      [],
    );
    transferComments(assignment, replacement);
    statement.expression = replacement;
    ctx.pattern = true;
  });
}

export function rewriteNavigatorAssignments(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.AssignmentExpression).forEach((path: any) => {
    if (
      !isNavigatorAssignment(path.node) ||
      path.parent?.node?.type !== "ExpressionStatement"
    ) {
      return;
    }
    const value = path.node.right;
    const replacement = {
      type: "CallExpression",
      callee: member("Object", "defineProperty"),
      arguments: [
        identifier("globalThis"),
        literal("navigator"),
        j.objectExpression([
          j.property("init", identifier("value"), value),
          j.property("init", identifier("writable"), j.literal(true)),
          j.property("init", identifier("configurable"), j.literal(true)),
        ]),
      ],
    } as any;
    transferComments(path.node, replacement);
    path.replace(replacement);
    ctx.pattern = true;
  });
}
