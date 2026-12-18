/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import {
  callTypeParameters,
  canonicalBuiltin,
  cloneAst,
  identifier,
  importActualCallFor,
  importTypeQuery,
  isBuiltinSpecifier,
  isFunctionLikeNode,
  isIdentifier,
  isMember,
  isTypeScriptTransformFile,
  j,
  literal,
  member,
  mockCallsFindIdentifierIsReference,
  mockCallsFindPatternDeclaresName,
  mockCallsFindScopeIntroducesName,
  nearestFunctionAncestor,
  requireActualSpecifier,
  staticStringLiteral,
  transferComments,
  type TransformContext,
  type TransformOptions,
} from "./shared.js";

function isMockCall(node: any): boolean {
  return node?.type === "CallExpression" && isMember(node.callee, "vi", "mock");
}

function returnObject(factory: any): any {
  if (
    factory?.type !== "ArrowFunctionExpression" &&
    factory?.type !== "FunctionExpression"
  ) {
    return null;
  }
  if (factory.body?.type === "ObjectExpression") {
    return factory.body;
  }
  if (factory.body?.type === "BlockStatement") {
    const statement = factory.body.body[0];
    if (
      factory.body.body.length === 1 &&
      statement?.type === "ReturnStatement"
    ) {
      return statement.argument?.type === "ObjectExpression"
        ? statement.argument
        : null;
    }
  }
  return null;
}

function hasImportOriginalBinding(factory: any): boolean {
  let found = false;
  for (const param of factory.params ?? []) {
    if (isIdentifier(param, "importOriginal")) found = true;
  }
  j(factory)
    .find(j.VariableDeclarator)
    .forEach((path: any) => {
      if (isIdentifier(path.node.id, "importOriginal")) found = true;
    });
  return found;
}

export function rewriteRequireActualFactories(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (
      !(
        isMember(node.callee, "vi", "mock") ||
        isMember(node.callee, "vi", "doMock")
      ) ||
      node.arguments.length < 2 ||
      !["Literal", "StringLiteral"].includes(node.arguments[0]?.type) ||
      typeof node.arguments[0].value !== "string"
    ) {
      return;
    }
    const specifier = node.arguments[0].value;
    const factory = node.arguments[1];
    if (
      !["ArrowFunctionExpression", "FunctionExpression"].includes(
        factory?.type,
      ) ||
      factory.body?.type !== "BlockStatement"
    ) {
      return;
    }
    const replacements: {
      statement: any;
      replacement: any;
      usesImportOriginal: boolean;
    }[] = [];
    let blockedFactory = false;
    for (const statement of factory.body.body) {
      if (
        statement?.type !== "VariableDeclaration" ||
        !["const", "let"].includes(statement.kind) ||
        statement.declarations.length !== 1
      ) {
        continue;
      }
      const declaration = statement.declarations[0];
      const init = declaration?.init;
      if (
        !isIdentifier(declaration.id) ||
        init?.type !== "CallExpression" ||
        !(
          isMember(init.callee, "jest", "requireActual") ||
          isMember(init.callee, "vi", "requireActual")
        ) ||
        !["Literal", "StringLiteral"].includes(init.arguments?.[0]?.type) ||
        typeof init.arguments[0].value !== "string"
      ) {
        continue;
      }
      if (
        (factory.params ?? []).length > 0 ||
        hasImportOriginalBinding(factory)
      ) {
        blockedFactory = true;
        break;
      }
      const actualSpecifier = init.arguments[0].value;
      const sameModule = actualSpecifier === specifier;
      const sourceTypes = callTypeParameters(init);
      const type =
        sourceTypes?.[0] ??
        (!sameModule && ctx.explicitAnyAllowed
          ? { type: "TSAnyKeyword" }
          : importTypeQuery(actualSpecifier));
      const typeParameters = isTypeScriptTransformFile(ctx.filePath)
        ? {
            type: "TSTypeParameterInstantiation",
            params: [type],
          }
        : null;
      const call = sameModule
        ? {
            type: "CallExpression",
            callee: identifier("importOriginal"),
            ...(typeParameters === null ? {} : { typeParameters }),
            arguments: [],
          }
        : {
            type: "CallExpression",
            callee: member("vi", "importActual"),
            ...(typeParameters === null ? {} : { typeParameters }),
            arguments: [literal(actualSpecifier)],
          };
      transferComments(init, call);
      const replacementDeclarator = {
        type: "VariableDeclarator",
        id: declaration.id,
        init: { type: "AwaitExpression", argument: call },
      };
      transferComments(declaration, replacementDeclarator);
      const replacement = {
        type: "VariableDeclaration",
        kind: statement.kind,
        declarations: [replacementDeclarator],
      };
      transferComments(statement, replacement);
      replacements.push({
        statement,
        usesImportOriginal: sameModule,
        replacement,
      });
    }
    if (blockedFactory) {
      ctx.blocked.push(
        "mock factory requireActual conflicts with parameters or importOriginal binding",
      );
      return;
    }
    if (replacements.length === 0) return;
    for (const { statement, replacement } of replacements) {
      const index = factory.body.body.indexOf(statement);
      if (index !== -1) factory.body.body[index] = replacement;
    }
    factory.async = true;
    if (replacements.some((replacement) => replacement.usesImportOriginal)) {
      factory.params = [identifier("importOriginal")];
    }
    ctx.pattern = true;
  });
}

export function rewriteRequireActualFactoryExpressions(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (
      !(
        isMember(node.callee, "vi", "mock") ||
        isMember(node.callee, "vi", "doMock")
      ) ||
      node.arguments.length < 2 ||
      !["Literal", "StringLiteral"].includes(node.arguments[0]?.type) ||
      typeof node.arguments[0].value !== "string"
    ) {
      return;
    }
    const specifier = node.arguments[0].value;
    const factory = node.arguments[1];
    if (
      !["ArrowFunctionExpression", "FunctionExpression"].includes(factory?.type)
    ) {
      return;
    }
    const replacements: {
      path: any;
      specifier: string;
      sameModule: boolean;
      sourceTypes: any[] | null;
    }[] = [];
    j(factory)
      .find(j.CallExpression)
      .forEach((actualPath: any) => {
        const actualSpecifier = requireActualSpecifier(actualPath.node);
        if (actualSpecifier === null) return;
        const sourceTypes = callTypeParameters(actualPath.node);
        if (sourceTypes !== null && sourceTypes.length !== 1) return;
        const innermost = nearestFunctionAncestor(actualPath);
        if (innermost?.node !== factory) return;
        replacements.push({
          path: actualPath,
          specifier: actualSpecifier,
          sameModule: actualSpecifier === specifier,
          sourceTypes,
        });
      });
    if (replacements.length === 0) return;
    const needsImportOriginal = replacements.some(
      (replacement) => replacement.sameModule,
    );
    if (
      needsImportOriginal &&
      ((factory.params ?? []).length > 0 || hasImportOriginalBinding(factory))
    ) {
      ctx.blocked.push(
        "mock factory requireActual conflicts with parameters or importOriginal binding",
      );
      return;
    }
    const typed = isTypeScriptTransformFile(ctx.filePath);
    for (const replacement of replacements) {
      const call = importActualCallFor(
        replacement.specifier,
        replacement.sameModule,
        replacement.sourceTypes,
        typed,
        ctx.explicitAnyAllowed,
      );
      transferComments(replacement.path.node, call);
      const awaited = { type: "AwaitExpression", argument: call } as any;
      transferComments(replacement.path.node, awaited);
      replacement.path.replace(awaited);
    }
    factory.async = true;
    if (needsImportOriginal) {
      factory.params = [identifier("importOriginal")];
    }
    ctx.pattern = true;
  });
}

function containsIdentifier(
  value: any,
  name: string,
  seen = new Set<any>(),
): boolean {
  if (value === null || typeof value !== "object" || seen.has(value)) {
    return false;
  }
  if (value.type === "Identifier" && value.name === name) {
    return true;
  }
  seen.add(value);
  return Object.entries(value).some(
    ([key, entry]) =>
      !["loc", "range", "start", "end", "comments"].includes(key) &&
      containsIdentifier(entry, name, seen),
  );
}

function freshPartialActualName(properties: any[]): string {
  for (let suffix = 0; ; suffix += 1) {
    const candidate = suffix === 0 ? "actual" : `actual${String(suffix)}`;
    if (!containsIdentifier(properties, candidate)) return candidate;
  }
}

export function rewritePartialFactories(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (!isMockCall(node) || node.arguments.length < 2) {
      return;
    }
    const specifierNode = node.arguments[0];
    if (
      !["Literal", "StringLiteral"].includes(specifierNode?.type) ||
      typeof specifierNode.value !== "string"
    ) {
      return;
    }
    const specifier = specifierNode.value;
    const factory = node.arguments[1];
    if ((factory?.params ?? []).length > 0) {
      return;
    }
    const object = returnObject(factory);
    if (object === null) {
      return;
    }
    let spreadIndex = -1;
    let actualSpecifier: string | null = null;
    let requireActualCall: any = null;
    for (const [index, property] of (object.properties ?? []).entries()) {
      if (
        property?.type !== "SpreadElement" &&
        property?.type !== "SpreadProperty"
      ) {
        continue;
      }
      const argument = property.argument ?? property.value;
      const candidate = requireActualSpecifier(argument);
      if (candidate === null) continue;
      spreadIndex = index;
      actualSpecifier = candidate;
      requireActualCall = argument;
      break;
    }
    if (spreadIndex === -1 || actualSpecifier === null) {
      return;
    }

    const sameModule = actualSpecifier === specifier;
    const originalSpread = object.properties[spreadIndex];
    const properties = object.properties.filter(
      (property: any, index: number) => {
        const key = property?.key;
        const isEsModule =
          isIdentifier(key, "__esModule") || key?.value === "__esModule";
        return index !== spreadIndex && !isEsModule;
      },
    );
    const actualName = freshPartialActualName(properties);
    const actualSpread = {
      type: "SpreadElement",
      argument: identifier(actualName),
    } as any;
    for (const comment of originalSpread?.comments ?? []) {
      if (comment.trailing === true) {
        ctx.partialSpreadTrailingComments.push({
          type: comment.type,
          value: comment.value,
        });
      }
    }
    transferComments(originalSpread, actualSpread);
    transferComments(originalSpread?.argument, actualSpread);
    const returnObjectNode = j.objectExpression([actualSpread, ...properties]);
    transferComments(object, returnObjectNode);
    const explicitTypes = callTypeParameters(requireActualCall);
    const actualType =
      explicitTypes?.length === 1
        ? explicitTypes[0]
        : !sameModule && ctx.explicitAnyAllowed
          ? { type: "TSAnyKeyword" }
          : importTypeQuery(actualSpecifier);
    const includeTypeParameters = isTypeScriptTransformFile(ctx.filePath);
    const typeParameters = {
      type: "TSTypeParameterInstantiation",
      params: [actualType],
    };
    const actualCall = {
      type: "CallExpression",
      callee: sameModule
        ? identifier("importOriginal")
        : member("vi", "importActual"),
      ...(includeTypeParameters ? { typeParameters } : {}),
      arguments: sameModule ? [] : [literal(actualSpecifier)],
    } as any;
    if (!sameModule) {
      ctx.crossModuleImportActuals.push({ name: actualName });
    }
    const awaitActual = {
      type: "VariableDeclaration",
      kind: "const",
      declarations: [
        {
          type: "VariableDeclarator",
          id: identifier(actualName),
          init: {
            type: "AwaitExpression",
            argument: actualCall,
          },
        },
      ],
    } as any;
    const replacementFactory = {
      type: "ArrowFunctionExpression",
      id: null,
      params: sameModule ? [identifier("importOriginal")] : [],
      body: {
        type: "BlockStatement",
        body: [awaitActual, j.returnStatement(returnObjectNode)],
      },
      async: true,
      generator: false,
      expression: false,
    } as any;
    transferComments(factory, replacementFactory);
    node.arguments[1] = replacementFactory;
    ctx.pattern = true;
  });
}

export function rewriteBareDefaultFactories(
  root: core.Collection,
  ctx: TransformContext,
  options: TransformOptions | undefined,
): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (!isMockCall(node) || node.arguments.length < 2) return;
    const factory = node.arguments[1];
    const specifier = staticStringLiteral(node.arguments?.[0]);
    const wrapsExistingValue =
      factory?.type === "ArrowFunctionExpression" &&
      ((factory.body?.type === "CallExpression" &&
        isMember(factory.body.callee, "vi", "fn")) ||
        ["FunctionExpression", "ClassExpression"].includes(factory.body?.type));
    const wrapsArrowDefault =
      factory?.type === "ArrowFunctionExpression" &&
      specifier !== null &&
      options?.defaultExportMockTargets?.has(specifier) === true &&
      (factory.params ?? []).length === 0 &&
      factory.async !== true &&
      factory.body?.type === "ArrowFunctionExpression";
    if (
      factory?.type === "ArrowFunctionExpression" &&
      (wrapsExistingValue || wrapsArrowDefault)
    ) {
      factory.body = j.objectExpression([
        j.property("init", identifier("default"), factory.body),
      ]);
      factory.expression = false;
      ctx.pattern = true;
    }
  });
}

function objectFactoryKeyIsForbidden(property: any): boolean {
  const key = property?.key;
  if (
    ["Literal", "StringLiteral"].includes(key?.type) &&
    ["default", "__esModule"].includes(key.value)
  ) {
    return true;
  }
  return (
    property?.computed !== true &&
    isIdentifier(key) &&
    ["default", "__esModule"].includes(key.name)
  );
}

function objectFactoryKeyIsUnknown(property: any): boolean {
  if (
    !["ObjectProperty", "Property", "ObjectMethod"].includes(property?.type) ||
    ["get", "set"].includes(property.kind)
  ) {
    return true;
  }
  return (
    property.computed === true &&
    !(
      ["Literal", "StringLiteral"].includes(property.key?.type) &&
      typeof property.key.value === "string"
    )
  );
}

function objectFactoryCanExposeDefault(object: any): boolean {
  for (const property of object.properties ?? []) {
    if (
      objectFactoryKeyIsForbidden(property) ||
      objectFactoryKeyIsUnknown(property)
    ) {
      return false;
    }
  }
  return true;
}

function factoryUsesIdentifier(factory: any, name: string): boolean {
  let used = false;
  j(factory)
    .find(j.Identifier)
    .forEach((path: any) => {
      if (path.node.name === name) used = true;
    });
  return used;
}

function freshFactoryIdentifier(factory: any): string {
  let name = "mod";
  let suffix = 1;
  while (factoryUsesIdentifier(factory, name)) {
    suffix += 1;
    name = `mod${String(suffix)}`;
  }
  return name;
}

function exposeFactoryObjectAsDefault(factory: any, object: any): void {
  const name = freshFactoryIdentifier(factory);
  if (object.extra !== undefined) {
    delete object.extra.parenthesized;
    delete object.extra.parenStart;
  }
  const declaration = j.variableDeclaration("const", [
    j.variableDeclarator(identifier(name), object),
  ]);
  const returnedObject = j.objectExpression([
    {
      type: "SpreadElement",
      argument: identifier(name),
    } as any,
    j.property("init", identifier("default"), identifier(name)),
  ]);
  const returnStatement = j.returnStatement(returnedObject);
  if (factory.body === object) {
    factory.body = j.blockStatement([declaration, returnStatement]);
    factory.expression = false;
    return;
  }
  const statements = factory.body?.body;
  if (!Array.isArray(statements)) return;
  const index = statements.findIndex(
    (statement: any) =>
      statement?.type === "ReturnStatement" && statement.argument === object,
  );
  if (index === -1) return;
  transferComments(statements[index], declaration);
  statements.splice(index, 1, declaration, returnStatement);
}

export function rewriteDefaultImportObjectFactories(
  root: core.Collection,
  ctx: TransformContext,
  options: TransformOptions | undefined,
): void {
  const defaultImportedSpecifiers = new Set<string>();
  root.find(j.ImportDeclaration).forEach((path: any) => {
    const node = path.node;
    if (
      node.importKind === "type" ||
      typeof node.source?.value !== "string" ||
      !(node.specifiers ?? []).some(
        (specifier: any) =>
          specifier.type === "ImportDefaultSpecifier" &&
          specifier.importKind !== "type",
      )
    ) {
      return;
    }
    defaultImportedSpecifiers.add(node.source.value);
  });
  if (
    defaultImportedSpecifiers.size === 0 &&
    (options?.defaultImportedBuiltins?.size ?? 0) === 0 &&
    (options?.defaultImportedMockTargets?.size ?? 0) === 0 &&
    (options?.defaultImportedPackages?.size ?? 0) === 0
  ) {
    return;
  }

  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (!isMockCall(node) || node.arguments.length < 2) return;
    const specifierNode = node.arguments[0];
    if (
      !["Literal", "StringLiteral"].includes(specifierNode?.type) ||
      typeof specifierNode.value !== "string"
    ) {
      return;
    }
    const specifier = specifierNode.value;
    const repoDefaultImportsBuiltin =
      isBuiltinSpecifier(specifier) &&
      options?.defaultImportedBuiltins?.has(canonicalBuiltin(specifier)) ===
        true;
    const repoDefaultImportsLocalMock =
      options?.defaultImportedMockTargets?.has(specifier) === true;
    const repoDefaultImportsPackage =
      options?.defaultImportedPackages?.has(specifier) === true;
    if (
      !defaultImportedSpecifiers.has(specifier) &&
      !repoDefaultImportsBuiltin &&
      !repoDefaultImportsLocalMock &&
      !repoDefaultImportsPackage
    ) {
      return;
    }
    const factory = node.arguments[1];
    const object = returnObject(factory);
    if (object === null || !objectFactoryCanExposeDefault(object)) return;
    exposeFactoryObjectAsDefault(factory, object);
    ctx.pattern = true;
  });
}

export function rewriteBuiltinMockSpecifierParity(
  root: core.Collection,
  ctx: TransformContext,
  options: TransformOptions | undefined,
): void {
  const builtinSpecifiers = options?.builtinSpecifiers;
  if (builtinSpecifiers === undefined || builtinSpecifiers.size === 0) return;
  const program = root.nodes()[0]?.program;
  if (program === undefined || !Array.isArray(program.body)) return;
  const body = program.body as any[];

  const importedSpecifiers = new Set<string>();
  root.find(j.ImportDeclaration).forEach((path: any) => {
    const node = path.node;
    if (node.importKind !== "type" && typeof node.source?.value === "string") {
      importedSpecifiers.add(node.source.value);
    }
  });

  const existingMockSpecifiers = new Set<string>();
  root.find(j.CallExpression).forEach((path: any) => {
    if (!isMockCall(path.node)) return;
    const specifier = staticStringLiteral(path.node.arguments?.[0]);
    if (specifier !== null) existingMockSpecifiers.add(specifier);
  });

  const candidates: {
    readonly statement: any;
    readonly call: any;
    readonly specifier: string;
  }[] = [];
  for (const statement of body) {
    if (statement?.type !== "ExpressionStatement") continue;
    const call = statement.expression;
    if (!isMockCall(call)) continue;
    const specifier = staticStringLiteral(call.arguments?.[0]);
    if (specifier !== null) {
      candidates.push({ statement, call, specifier });
    }
  }

  for (const { statement, call, specifier } of candidates) {
    if (!isBuiltinSpecifier(specifier)) continue;
    const bare = canonicalBuiltin(specifier);
    const alt = specifier.startsWith("node:") ? bare : `node:${bare}`;
    const used = builtinSpecifiers.get(bare);
    if (used?.has(alt) !== true || existingMockSpecifiers.has(alt)) continue;

    if (importedSpecifiers.has(specifier) || used.has(specifier)) {
      const clonedCall = cloneAst(call, true);
      clonedCall.arguments = [
        literal(alt),
        ...call.arguments
          .slice(1)
          .map((argument: any) => cloneAst(argument, true)),
      ];
      const companion = j.expressionStatement(clonedCall);
      const index = body.indexOf(statement);
      if (index === -1) continue;
      body.splice(index + 1, 0, companion);
    } else {
      call.arguments[0] = literal(alt);
    }
    ctx.pattern = true;
  }
}

function isStaticLiteralValue(node: any): boolean {
  return [
    "Literal",
    "StringLiteral",
    "NumericLiteral",
    "BooleanLiteral",
    "NullLiteral",
  ].includes(node?.type);
}

function isViFnChain(node: any): boolean {
  if (node?.type !== "CallExpression") {
    return false;
  }
  if (isMember(node.callee, "vi", "fn")) {
    return true;
  }
  return (
    node.callee?.type === "MemberExpression" &&
    isIdentifier(node.callee.property) &&
    typeof node.callee.property.name === "string" &&
    /^mock[A-Z]/.test(node.callee.property.name) &&
    isViFnChain(node.callee.object)
  );
}

function isHoistableMockObject(node: any): boolean {
  return Boolean(
    node?.type === "ObjectExpression" &&
    (node.properties ?? []).every(
      (property: any) =>
        ["ObjectProperty", "Property"].includes(property?.type) &&
        property.computed !== true &&
        property.method !== true &&
        (isViFnChain(property.value) || isStaticLiteralValue(property.value)),
    ),
  );
}

function functionScopeVarDeclaresName(node: any, name: string): boolean {
  const visit = (value: any): boolean => {
    if (Array.isArray(value)) {
      return value.some((entry) => visit(entry));
    }
    if (value === null || typeof value !== "object") return false;
    if (isFunctionLikeNode(value)) return false;
    if (
      value.type === "VariableDeclaration" &&
      value.kind === "var" &&
      (value.declarations ?? []).some((declaration: any) =>
        mockCallsFindPatternDeclaresName(declaration?.id, name),
      )
    ) {
      return true;
    }
    return Object.entries(value).some(
      ([key, entry]) =>
        !["loc", "range", "start", "end", "tokens", "comments"].includes(key) &&
        entry !== null &&
        (typeof entry === "object" || Array.isArray(entry)) &&
        visit(entry),
    );
  };
  return visit(node?.body);
}

function hoistedFactoryReferenceIsShadowed(
  path: any,
  factory: any,
  name: string,
): boolean {
  const functionScopes: any[] = [];
  for (let current = path.parent; current != null; current = current.parent) {
    if (isFunctionLikeNode(current.node)) functionScopes.push(current.node);
    if (mockCallsFindScopeIntroducesName(current.node, name)) return true;
    if (current.node === factory) break;
  }
  return functionScopes.some((scope) =>
    functionScopeVarDeclaresName(scope, name),
  );
}

function isImmediatelyInvokedFunction(path: any): boolean {
  const parent = path.parent?.node;
  return (
    ["CallExpression", "OptionalCallExpression", "NewExpression"].includes(
      parent?.type,
    ) && parent.callee === path.node
  );
}

function hoistedFactoryReferenceIsDeferred(path: any, factory: any): boolean {
  let child = path.node;
  for (
    let current = path.parent;
    current != null && current.node !== factory;
    current = current.parent
  ) {
    if (
      isFunctionLikeNode(current.node) &&
      (child === current.node.body ||
        (current.node.params ?? []).includes(child)) &&
      !isImmediatelyInvokedFunction(current)
    ) {
      return true;
    }
    child = current.node;
  }
  return false;
}

function containsAwaitImport(value: any): boolean {
  if (Array.isArray(value)) {
    return value.some((entry) => containsAwaitImport(entry));
  }
  if (value === null || typeof value !== "object") return false;
  if (
    value.type === "AwaitExpression" &&
    value.argument?.type === "CallExpression" &&
    value.argument.callee?.type === "Import"
  ) {
    return true;
  }
  if (isFunctionLikeNode(value)) return false;
  return Object.entries(value).some(
    ([key, entry]) =>
      !["loc", "range", "start", "end", "tokens", "comments"].includes(key) &&
      entry !== null &&
      (typeof entry === "object" || Array.isArray(entry)) &&
      containsAwaitImport(entry),
  );
}

function objectExpressionHasDefaultKey(node: any): boolean {
  return (node?.properties ?? []).some((property: any) => {
    if (
      !["ObjectProperty", "Property", "ObjectMethod"].includes(property?.type)
    ) {
      return false;
    }
    if (property.computed === true) {
      return staticStringLiteral(property.key) === "default";
    }
    return (
      isIdentifier(property.key, "default") || property.key?.value === "default"
    );
  });
}

function mockFactoryReturnedExpression(factory: any): {
  expression: any;
  returnStatement: any;
} | null {
  if (
    !["ArrowFunctionExpression", "FunctionExpression"].includes(
      factory?.type,
    ) ||
    (factory.params ?? []).length !== 0
  ) {
    return null;
  }
  if (factory.body?.type !== "BlockStatement") {
    return { expression: factory.body, returnStatement: null };
  }
  const statement = factory.body.body[0];
  if (
    factory.body.body.length === 1 &&
    statement?.type === "ReturnStatement" &&
    statement.argument !== null &&
    statement.argument !== undefined
  ) {
    return { expression: statement.argument, returnStatement: statement };
  }
  return null;
}

function wrapJsonMockFactoryExpression(factory: any): boolean {
  const returned = mockFactoryReturnedExpression(factory);
  if (returned === null) return false;
  const expression = returned.expression;
  if (
    expression?.type === "ObjectExpression" &&
    objectExpressionHasDefaultKey(expression)
  ) {
    return false;
  }
  const spreadable =
    isIdentifier(expression) || expression?.type === "ObjectExpression";
  const defaultOnly = [
    "Literal",
    "StringLiteral",
    "NumericLiteral",
    "BooleanLiteral",
    "NullLiteral",
    "ArrayExpression",
  ].includes(expression?.type);
  if (!spreadable && !defaultOnly) return false;
  const spreadExpression = cloneAst(expression, true);
  const defaultExpression = cloneAst(expression, true);
  for (const clone of [spreadExpression, defaultExpression]) {
    delete clone.extra;
    delete clone.comments;
    delete clone.leadingComments;
    delete clone.trailingComments;
  }
  const wrapped = spreadable
    ? j.objectExpression([
        {
          type: "SpreadElement",
          argument: spreadExpression,
        } as any,
        j.property("init", identifier("default"), defaultExpression),
      ])
    : j.objectExpression([
        j.property("init", identifier("default"), defaultExpression),
      ]);
  transferComments(expression, wrapped);
  if (returned.returnStatement === null) {
    factory.body = wrapped;
  } else {
    returned.returnStatement.argument = wrapped;
  }
  return true;
}

export function rewriteResetModulesHookMocks(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.BlockStatement).forEach((path: any) => {
    const fn = path.parent?.node;
    if (!isFunctionLikeNode(fn) || fn.body !== path.node || fn.async !== true) {
      return;
    }
    const body: any[] = path.node.body ?? [];
    const resetIndex = body.findIndex(
      (statement: any) =>
        statement?.type === "ExpressionStatement" &&
        statement.expression?.type === "CallExpression" &&
        isMember(statement.expression.callee, "vi", "resetModules") &&
        statement.expression.arguments.length === 0,
    );
    if (resetIndex === -1) return;
    let changed = false;
    for (let index = resetIndex + 1; index < body.length; index += 1) {
      const statement = body[index];
      const expression = statement?.expression;
      if (
        statement?.type !== "ExpressionStatement" ||
        expression?.type !== "CallExpression" ||
        !isMember(expression.callee, "vi", "mock") ||
        ![1, 2].includes(expression.arguments.length)
      ) {
        continue;
      }
      const specifier = staticStringLiteral(expression.arguments[0]);
      if (specifier === null) continue;
      const hasLaterImport = body
        .slice(index + 1)
        .some((laterStatement: any) => containsAwaitImport(laterStatement));
      if (!hasLaterImport) continue;
      const property = identifier("doMock");
      transferComments(expression.callee.property, property);
      expression.callee.property = property;
      if (specifier.endsWith(".json") && expression.arguments.length === 2) {
        wrapJsonMockFactoryExpression(expression.arguments[1]);
      }
      changed = true;
    }
    if (changed) ctx.pattern = true;
  });
}

export function rewriteHoistedFactories(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const declarations = new Map<string, any>();
  root.find(j.VariableDeclarator).forEach((path: any) => {
    if (
      isIdentifier(path.node.id) &&
      path.parent?.node?.type === "VariableDeclaration" &&
      path.parent?.parent?.node?.type === "Program"
    ) {
      declarations.set(path.node.id.name, path);
    }
  });
  const captured = new Map<string, { path: any; factory: any }[]>();
  root.find(j.CallExpression).forEach((path: any) => {
    if (!isMockCall(path.node) || path.node.arguments.length < 2) return;
    const factory = path.node.arguments[1];
    j(path.get("arguments", 1))
      .find(j.Identifier)
      .forEach((idPath: any) => {
        if (!mockCallsFindIdentifierIsReference(idPath)) return;
        const name = idPath.node.name;
        if (!declarations.has(name)) return;
        if (hoistedFactoryReferenceIsShadowed(idPath, factory, name)) return;
        const references = captured.get(name) ?? [];
        references.push({ path: idPath, factory });
        captured.set(name, references);
      });
  });
  for (const name of [...captured.keys()].sort()) {
    const declarationPath = declarations.get(name);
    const init = declarationPath.node.init;
    const isDirectMock =
      init?.type === "CallExpression" && isMember(init.callee, "vi", "fn");
    const isMockObject = isHoistableMockObject(init);
    if (
      declarationPath.parent.node.kind !== "const" ||
      declarationPath.parent.node.declarations.length !== 1 ||
      (!isDirectMock && !isMockObject)
    ) {
      const references = captured.get(name) ?? [];
      if (
        references.length === 0 ||
        references.some(
          ({ path, factory }) =>
            !hoistedFactoryReferenceIsDeferred(path, factory),
        )
      ) {
        ctx.blocked.push("mock factory capture could not be hoisted safely");
      }
      continue;
    }
    ctx.pattern = true;
    if (isMockObject) {
      declarationPath.node.init = {
        type: "CallExpression",
        callee: member("vi", "hoisted"),
        arguments: [
          {
            type: "ArrowFunctionExpression",
            params: [],
            body: init,
            async: false,
            generator: false,
            expression: true,
          },
        ],
      };
      continue;
    }
    declarationPath.node.id = {
      type: "ObjectPattern",
      properties: [
        {
          type: "Property",
          key: identifier(name),
          value: identifier(name),
          shorthand: true,
          computed: false,
          kind: "init",
        },
      ],
    };
    declarationPath.node.init = {
      type: "CallExpression",
      callee: member("vi", "hoisted"),
      arguments: [
        {
          type: "ArrowFunctionExpression",
          params: [],
          body: j.objectExpression([
            j.property("init", identifier(name), init),
          ]),
          async: false,
          generator: false,
          expression: true,
        },
      ],
    };
  }
}

export function moveNestedMocks(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const program = root.nodes()[0]?.program;
  if (program === undefined) return;
  const movable: any[] = [];
  root.find(j.ExpressionStatement).forEach((path: any) => {
    if (
      path.parent?.node?.type !== "Program" &&
      isMockCall(path.node.expression) &&
      path.node.expression.arguments.length === 1
    ) {
      movable.push(path);
    }
  });
  for (const path of movable.reverse()) {
    const statement = path.node;
    ctx.pattern = true;
    path.prune();
    const insertion = program.body.findIndex((statementNode: any) => {
      const expression =
        statementNode.type === "ExpressionStatement"
          ? statementNode.expression
          : null;
      return (
        expression?.type === "CallExpression" &&
        isIdentifier(expression.callee) &&
        ["describe", "test", "it"].includes(expression.callee.name)
      );
    });
    program.body.splice(
      insertion === -1 ? program.body.length : insertion,
      0,
      statement,
    );
  }
}
