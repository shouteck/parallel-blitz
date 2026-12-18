/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import {
  callTypeParameters,
  cloneAst,
  identifier,
  importActualCallFor,
  importTypeQuery,
  isFunctionLikeNode,
  isMember,
  isTypeScriptTransformFile,
  j,
  literal,
  member,
  nearestFunctionAncestor,
  refuseOnce,
  requireActualSpecifier,
  transferComments,
  type TransformContext,
  tsTypeAnnotation,
} from "./shared.js";

function isModuleMockFactoryFunction(path: any): boolean {
  const call = path.parent?.node;
  return (
    call?.type === "CallExpression" &&
    (isMember(call.callee, "vi", "mock") ||
      isMember(call.callee, "vi", "doMock")) &&
    (call.arguments ?? []).includes(path.node)
  );
}

function insideModuleMockFactory(path: any): boolean {
  for (let current = path.parent; current != null; current = current.parent) {
    if (
      isFunctionLikeNode(current.node) &&
      isModuleMockFactoryFunction(current)
    ) {
      return true;
    }
  }
  return false;
}

function callBaseIdentifierName(call: any): string | null {
  if (call?.type !== "CallExpression") return null;
  let callee = call.callee;
  while (
    callee?.type === "TaggedTemplateExpression" ||
    callee?.type === "CallExpression"
  ) {
    callee =
      callee.type === "TaggedTemplateExpression" ? callee.tag : callee.callee;
  }
  while (callee?.type === "MemberExpression") {
    callee = callee.object;
  }
  return callee?.type === "Identifier" ? callee.name : null;
}

function testContextCallbackName(path: any): string | null {
  const call = path.parent?.node;
  if (!(call?.arguments ?? []).includes(path.node)) return null;
  const base = callBaseIdentifierName(call);
  return [
    "describe",
    "beforeAll",
    "beforeEach",
    "afterAll",
    "afterEach",
    "it",
    "test",
  ].includes(base ?? "")
    ? base
    : null;
}

function outerTestContextCallback(path: any): any {
  for (let current = path.parent; current != null; current = current.parent) {
    if (
      isFunctionLikeNode(current.node) &&
      testContextCallbackName(current) !== null
    ) {
      return current;
    }
  }
  return null;
}

function outerDescribeCallback(path: any): any {
  for (let current = path.parent; current != null; current = current.parent) {
    if (
      isFunctionLikeNode(current.node) &&
      testContextCallbackName(current) === "describe"
    ) {
      return current;
    }
  }
  return null;
}

function testEntryCallName(node: any): string | null {
  const base = callBaseIdentifierName(node);
  return ["describe", "it", "test"].includes(base ?? "") ? base : null;
}

function programHasTopLevelTestEntry(program: any): boolean {
  return (program.body ?? []).some(
    (statement: any) =>
      statement?.type === "ExpressionStatement" &&
      testEntryCallName(statement.expression) !== null,
  );
}

function isProgramOrExportedProgramStatement(path: any): boolean {
  const parent = path.parent;
  if (parent?.node?.type === "Program") return true;
  return (
    ["ExportNamedDeclaration", "ExportDefaultDeclaration"].includes(
      parent?.node?.type,
    ) && parent.parent?.node?.type === "Program"
  );
}

function isTopLevelHelperFunction(path: any): boolean {
  if (path.node?.type === "FunctionDeclaration") {
    return isProgramOrExportedProgramStatement(path);
  }
  if (
    !["ArrowFunctionExpression", "FunctionExpression"].includes(path.node?.type)
  ) {
    return false;
  }
  const declarator = path.parent;
  if (
    declarator?.node?.type !== "VariableDeclarator" ||
    declarator.node.init !== path.node
  ) {
    return false;
  }
  const declaration = declarator.parent;
  return (
    declaration?.node?.type === "VariableDeclaration" &&
    isProgramOrExportedProgramStatement(declaration)
  );
}

function outerTopLevelHelperFunction(path: any): any {
  for (let current = path; current != null; current = current.parent) {
    if (isTopLevelHelperFunction(current)) return current;
  }
  return null;
}

// The variable is named after the module's file (or package) name, so
// '../../jest.config.js' becomes actualJestConfig and 'fs' becomes actualFs.
// An index file takes its folder's name.
// https://vitest.dev/api/vi.html#vi-importactual
function actualNameStem(specifier: string): string {
  const segments = specifier
    .split("/")
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
  let stem = segments.at(-1) ?? "";
  if (/^index(\.[^.]+)?$/.test(stem) && segments.length > 1) {
    stem = segments.at(-2) ?? stem;
  }
  if (segments.length > 1 || specifier.startsWith(".")) {
    stem = stem.replace(/\.[cm]?[jt]sx?$|\.json$/, "");
  }
  const words = stem.split(/[^A-Za-z0-9]+/).filter((word) => word !== "");
  const pascal = words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
  return pascal === "" ? "Module" : pascal;
}

function freshSyncActualName(
  usedNames: Set<string>,
  specifier: string,
): string {
  const base = `actual${actualNameStem(specifier)}`;
  for (let suffix = 0; ; suffix += 1) {
    const candidate = suffix === 0 ? base : `${base}${String(suffix)}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }
}

function syncActualType(
  specifier: string,
  explicitType: any,
  typed: boolean,
  explicitAnyAllowed: boolean,
): any {
  if (!typed) return null;
  const fallback = explicitAnyAllowed
    ? { type: "TSAnyKeyword" }
    : importTypeQuery(specifier);
  return cloneAst(explicitType ?? fallback, true);
}

function syncActualVariableDeclaration(name: string, type: any): any {
  const id = identifier(name);
  if (type !== null) {
    id.typeAnnotation = tsTypeAnnotation(cloneAst(type, true));
  }
  return {
    type: "VariableDeclaration",
    kind: "let",
    declarations: [
      {
        type: "VariableDeclarator",
        id,
        init: null,
      },
    ],
  } as any;
}

function syncActualBeforeAllStatement(
  name: string,
  specifier: string,
  type: any,
  useLazyBeforeEach = false,
): any {
  const importActualCall = {
    type: "CallExpression",
    callee: member("vi", "importActual"),
    arguments: [literal(specifier)],
  } as any;
  if (type !== null) {
    importActualCall.typeParameters = {
      type: "TSTypeParameterInstantiation",
      params: [cloneAst(type, true)],
    };
  }
  const assignmentStatement = {
    type: "ExpressionStatement",
    expression: {
      type: "AssignmentExpression",
      operator: "=",
      left: identifier(name),
      right: {
        type: "AwaitExpression",
        argument: importActualCall,
      },
    },
  };
  const bodyStatements = useLazyBeforeEach
    ? [
        {
          type: "IfStatement",
          test: {
            type: "BinaryExpression",
            operator: "===",
            left: identifier(name),
            right: identifier("undefined"),
          },
          consequent: {
            type: "BlockStatement",
            body: [assignmentStatement],
          },
          alternate: null,
        },
      ]
    : [assignmentStatement];
  return {
    type: "ExpressionStatement",
    expression: {
      type: "CallExpression",
      callee: identifier(useLazyBeforeEach ? "beforeEach" : "beforeAll"),
      arguments: [
        {
          type: "ArrowFunctionExpression",
          id: null,
          params: [],
          body: {
            type: "BlockStatement",
            body: bodyStatements,
          },
          async: true,
          generator: false,
          expression: false,
        },
      ],
    },
  } as any;
}

// Refusal guards for requireActual preloads. Each guard leaves the Jest call
// in place and records a named refusal, so the file is refused instead of
// migrated with changed semantics.
const REFUSE_ACTUAL_PRELOAD_MODULE_RESET =
  "requireActual preload refused: the file resets, isolates or re-mocks modules, so Jest loads a fresh actual module where a preload would reuse one";

const REFUSE_ACTUAL_PRELOAD_ENV_WRITE =
  "requireActual preload refused: process.env or a global changes before the call, so a preload would load the module too early";

function fileUsesDynamicModuleRegistry(root: core.Collection): boolean {
  return root
    .find(j.CallExpression)
    .some((path: any) =>
      ["jest", "vi"].some((object) =>
        [
          "resetModules",
          "isolateModules",
          "isolateModulesAsync",
          "doMock",
        ].some((method) => isMember(path.node.callee, object, method)),
      ),
    );
}

function nodeStart(node: any): number {
  if (typeof node?.start === "number") return node.start as number;
  const line = Number(node?.loc?.start?.line ?? 0);
  const column = Number(node?.loc?.start?.column ?? 0);
  return line * 1_000_000 + column;
}

function isEnvOrGlobalTarget(node: any): boolean {
  if (node?.type === "Identifier") {
    return ["global", "globalThis", "window", "self"].includes(node.name);
  }
  return (
    (node?.type === "MemberExpression" ||
      node?.type === "OptionalMemberExpression") &&
    node.object?.type === "Identifier" &&
    node.object.name === "process" &&
    node.property?.type === "Identifier" &&
    node.property.name === "env" &&
    node.computed !== true
  );
}

function writesEnvOrGlobal(node: any): boolean {
  const memberObject = (target: any): any =>
    target?.type === "MemberExpression" ||
    target?.type === "OptionalMemberExpression"
      ? target.object
      : null;
  if (node?.type === "AssignmentExpression") {
    return isEnvOrGlobalTarget(memberObject(node.left));
  }
  if (node?.type === "UnaryExpression" && node.operator === "delete") {
    return isEnvOrGlobalTarget(memberObject(node.argument));
  }
  if (node?.type === "UpdateExpression") {
    return isEnvOrGlobalTarget(memberObject(node.argument));
  }
  if (node?.type === "CallExpression") {
    const callee = node.callee;
    if (
      ["jest", "vi"].some((object) =>
        ["stubEnv", "stubGlobal", "replaceProperty"].some((method) =>
          isMember(callee, object, method),
        ),
      )
    ) {
      return true;
    }
    return (
      callee?.type === "MemberExpression" &&
      callee.object?.type === "Identifier" &&
      callee.object.name === "Object" &&
      callee.property?.type === "Identifier" &&
      ["assign", "defineProperty", "defineProperties"].includes(
        callee.property.name,
      ) &&
      isEnvOrGlobalTarget(node.arguments?.[0])
    );
  }
  return false;
}

/** True when `scope` writes process.env or a global before `call` starts. */
function envOrGlobalWrittenBefore(scope: any, call: any): boolean {
  if (scope?.node == null) return false;
  const callStart = nodeStart(call);
  let found = false;
  j(scope.node)
    .find(j.Node)
    .forEach((path: any) => {
      if (found) return;
      if (nodeStart(path.node) >= callStart) return;
      if (writesEnvOrGlobal(path.node)) found = true;
    });
  return found;
}

function directProgramScope(path: any): boolean {
  for (let current = path.parent; current != null; current = current.parent) {
    if (current.node?.type === "Program") return true;
    if (
      [
        "ClassStaticBlock",
        "StaticBlock",
        "ClassBody",
        "ClassDeclaration",
        "ClassExpression",
      ].includes(current.node?.type)
    ) {
      return false;
    }
  }
  return false;
}

export function rewriteModuleScopeRequireActual(
  root: core.Collection,
  ctx: TransformContext,
  setupFile: boolean,
): void {
  const program = root.nodes()[0]?.program;
  if (program === undefined) return;
  if (!setupFile && !programHasTopLevelTestEntry(program)) return;
  const dynamicModuleRegistry = fileUsesDynamicModuleRegistry(root);
  const typed = isTypeScriptTransformFile(ctx.filePath);
  root.find(j.CallExpression).forEach((path: any) => {
    const specifier = requireActualSpecifier(path.node);
    if (specifier === null) return;
    const sourceTypes = callTypeParameters(path.node);
    if (sourceTypes !== null && sourceTypes.length !== 1) return;
    if (insideModuleMockFactory(path)) return;
    if (nearestFunctionAncestor(path) !== null) return;
    if (!directProgramScope(path)) return;
    if (dynamicModuleRegistry) {
      refuseOnce(ctx, REFUSE_ACTUAL_PRELOAD_MODULE_RESET);
      return;
    }
    if (envOrGlobalWrittenBefore({ node: program }, path.node)) {
      refuseOnce(ctx, REFUSE_ACTUAL_PRELOAD_ENV_WRITE);
      return;
    }
    const call = importActualCallFor(
      specifier,
      false,
      sourceTypes,
      typed,
      ctx.explicitAnyAllowed,
    );
    transferComments(path.node, call);
    const awaited = { type: "AwaitExpression", argument: call } as any;
    transferComments(path.node, awaited);
    path.replace(awaited);
    ctx.pattern = true;
  });
}

export function rewriteDescribeBodyRequireActual(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const dynamicModuleRegistry = fileUsesDynamicModuleRegistry(root);
  const typed = isTypeScriptTransformFile(ctx.filePath);
  root.find(j.CallExpression).forEach((path: any) => {
    const specifier = requireActualSpecifier(path.node);
    if (specifier === null) return;
    const sourceTypes = callTypeParameters(path.node);
    if (sourceTypes !== null && sourceTypes.length !== 1) return;
    if (insideModuleMockFactory(path)) return;
    const describeCallback = nearestFunctionAncestor(path);
    if (
      describeCallback === null ||
      testContextCallbackName(describeCallback) !== "describe" ||
      describeCallback.node.body?.type !== "BlockStatement"
    ) {
      return;
    }
    let inDescribeBody = false;
    for (
      let current = path;
      current != null && current !== describeCallback;
      current = current.parent
    ) {
      if (current.node === describeCallback.node.body) {
        inDescribeBody = true;
        break;
      }
    }
    if (!inDescribeBody) return;
    if (dynamicModuleRegistry) {
      refuseOnce(ctx, REFUSE_ACTUAL_PRELOAD_MODULE_RESET);
      return;
    }
    if (envOrGlobalWrittenBefore(describeCallback, path.node)) {
      refuseOnce(ctx, REFUSE_ACTUAL_PRELOAD_ENV_WRITE);
      return;
    }
    const call = importActualCallFor(
      specifier,
      false,
      sourceTypes,
      typed,
      ctx.explicitAnyAllowed,
    );
    transferComments(path.node, call);
    const awaited = { type: "AwaitExpression", argument: call } as any;
    transferComments(path.node, awaited);
    path.replace(awaited);
    describeCallback.node.async = true;
    ctx.pattern = true;
  });
}

export function rewriteSyncRequireActualViaBeforeAll(
  root: core.Collection,
  ctx: TransformContext,
): void {
  const program = root.nodes()[0]?.program;
  if (program === undefined) return;
  const dynamicModuleRegistry = fileUsesDynamicModuleRegistry(root);
  interface ActualUse {
    readonly specifier: string;
    readonly explicitType: any;
    readonly paths: any[];
  }
  interface ActualGroup {
    readonly body: any[];
    readonly programGroup: boolean;
    readonly specifiers: Map<string, ActualUse>;
  }
  const groups = new Map<any, ActualGroup>();
  const helperProgramKey = {};
  const typed = isTypeScriptTransformFile(ctx.filePath);
  const hasTopLevelTestEntry = programHasTopLevelTestEntry(program);

  root.find(j.CallExpression).forEach((path: any) => {
    const specifier = requireActualSpecifier(path.node);
    if (specifier === null) return;
    const explicitTypes = callTypeParameters(path.node);
    if (explicitTypes !== null && explicitTypes.length !== 1) return;
    if (insideModuleMockFactory(path)) return;
    const innermostFunction = nearestFunctionAncestor(path);
    if (innermostFunction === null) return;
    const innerTestName = testContextCallbackName(innermostFunction);
    if (innerTestName === "describe" || innerTestName === "beforeAll") return;

    const outerTestCallback =
      innerTestName !== null
        ? innermostFunction
        : outerTestContextCallback(innermostFunction);
    let key: any;
    let body: any[];
    let programGroup: boolean;
    if (outerTestCallback === null) {
      if (!hasTopLevelTestEntry) return;
      if (outerTopLevelHelperFunction(innermostFunction) === null) return;
      key = helperProgramKey;
      body = program.body;
      programGroup = true;
    } else {
      const describeCallback = outerDescribeCallback(innermostFunction);
      const describeBody = describeCallback?.node?.body;
      if (
        describeCallback !== null &&
        describeBody?.type !== "BlockStatement"
      ) {
        return;
      }
      programGroup = describeCallback === null;
      key = programGroup ? program : describeBody;
      body = programGroup ? program.body : describeBody.body;
    }
    if (dynamicModuleRegistry) {
      refuseOnce(ctx, REFUSE_ACTUAL_PRELOAD_MODULE_RESET);
      return;
    }
    if (
      envOrGlobalWrittenBefore(
        outerTestCallback ?? outerTopLevelHelperFunction(innermostFunction),
        path.node,
      )
    ) {
      refuseOnce(ctx, REFUSE_ACTUAL_PRELOAD_ENV_WRITE);
      return;
    }
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        body,
        programGroup,
        specifiers: new Map<string, ActualUse>(),
      };
      groups.set(key, group);
    }
    let use = group.specifiers.get(specifier);
    if (use === undefined) {
      use = {
        specifier,
        explicitType: explicitTypes?.[0] ?? null,
        paths: [],
      };
      group.specifiers.set(specifier, use);
    }
    use.paths.push(path);
  });

  if (groups.size === 0) return;
  const usedNames = new Set<string>();
  root.find(j.Identifier).forEach((path: any) => {
    if (typeof path.node.name === "string") usedNames.add(path.node.name);
  });

  const topLevelBeforeEachIndex = (program.body ?? []).reduce(
    (last: number, statement: any, index: number) =>
      statement?.type === "ExpressionStatement" &&
      callBaseIdentifierName(statement.expression) === "beforeEach"
        ? index
        : last,
    -1,
  );
  const useLazyBeforeEach = topLevelBeforeEachIndex !== -1;

  const replacements: { path: any; name: string; original: any }[] = [];
  let changed = false;
  for (const group of groups.values()) {
    const declarationsToInsert: any[] = [];
    const hooksToInsert: any[] = [];
    for (const use of group.specifiers.values()) {
      const name = freshSyncActualName(usedNames, use.specifier);
      const type = syncActualType(
        use.specifier,
        use.explicitType,
        typed,
        ctx.explicitAnyAllowed,
      );
      declarationsToInsert.push(syncActualVariableDeclaration(name, type));
      hooksToInsert.push(
        syncActualBeforeAllStatement(
          name,
          use.specifier,
          type,
          useLazyBeforeEach,
        ),
      );
      for (const path of use.paths) {
        replacements.push({ path, name, original: path.node });
      }
    }
    if (declarationsToInsert.length === 0) continue;
    if (useLazyBeforeEach && group.programGroup) {
      const declIndex = group.body.findIndex(
        (statement: any) => statement?.type !== "ImportDeclaration",
      );
      const insertAt = declIndex === -1 ? group.body.length : declIndex;
      group.body.splice(insertAt, 0, ...declarationsToInsert);
      const afterBeforeEach = group.body.reduce(
        (last: number, statement: any, index: number) =>
          statement?.type === "ExpressionStatement" &&
          callBaseIdentifierName(statement.expression) === "beforeEach"
            ? index + 1
            : last,
        insertAt + declarationsToInsert.length,
      );
      group.body.splice(afterBeforeEach, 0, ...hooksToInsert);
    } else {
      const inserted: any[] = [];
      for (let i = 0; i < declarationsToInsert.length; i += 1) {
        inserted.push(declarationsToInsert[i], hooksToInsert[i]);
      }
      const insertionIndex = group.programGroup
        ? group.body.findIndex(
            (statement: any) => statement?.type !== "ImportDeclaration",
          )
        : 0;
      group.body.splice(
        insertionIndex === -1 ? group.body.length : insertionIndex,
        0,
        ...inserted,
      );
    }
    changed = true;
  }

  for (const replacement of replacements) {
    const id = identifier(replacement.name);
    transferComments(replacement.original, id);
    replacement.path.replace(id);
  }
  if (changed) ctx.pattern = true;
}
