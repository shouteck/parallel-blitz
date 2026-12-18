/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import { builtinModules, isBuiltin } from "node:module";
import type * as core from "jscodeshift";
import {
  identifier,
  isBuiltinSpecifier,
  isIdentifier,
  isMember,
  isModuleMockingCall,
  j,
  literal,
  nearestEnclosingFunction,
  requireCallbackInfo,
  transferComments,
  type TransformContext,
} from "./shared.js";

function requireInsideExpect(path: any, stop: any): boolean {
  let current = path.parent;
  while (current != null && current !== stop) {
    if (
      current.node?.type === "CallExpression" &&
      isIdentifier(current.node.callee, "expect")
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function rewriteRequireCacheDeletion(root: core.Collection): void {
  root.find(j.ExpressionStatement).forEach((path: any) => {
    const expression = path.node.expression;
    if (
      expression?.type !== "UnaryExpression" ||
      expression.operator !== "delete" ||
      expression.argument?.type !== "MemberExpression" ||
      expression.argument.computed !== true ||
      !isMember(expression.argument.object, "require", "cache") ||
      expression.argument.property?.type !== "CallExpression" ||
      !isMember(expression.argument.property.callee, "require", "resolve") ||
      expression.argument.property.arguments?.length !== 1
    ) {
      return;
    }
    const body = path.parent?.node?.body;
    const index = Array.isArray(body) ? body.indexOf(path.node) : -1;
    const next = index === -1 ? null : body[index + 1];
    const previous = index > 0 ? body[index - 1] : null;
    const comments = (path.node.comments ?? []).map((comment: any) => ({
      ...comment,
      parallelBlitzKeepWithStatement: true,
    }));
    if (next != null && comments.length > 0) {
      next.comments = [...(next.comments ?? []), ...comments];
    } else if (previous != null && comments.length > 0) {
      previous.comments = [
        ...(previous.comments ?? []),
        ...comments.map((comment: any) => ({
          ...comment,
          leading: false,
          trailing: true,
        })),
      ];
    }
    path.prune();
  });
}

export function rewriteRequireImports(
  root: core.Collection,
  ctx: TransformContext,
): void {
  rewriteRequireCacheDeletion(root);
  const program = root.nodes()[0].program;
  const mocked = new Set<string>();
  const doMocked = new Set<string>();
  let hasModuleReset = false;
  let hasModuleMocking = ctx.sourceHasModuleMocking;
  root.find(j.CallExpression).forEach((path: any) => {
    const callee = path.node.callee;
    if (
      callee?.type !== "MemberExpression" ||
      !["jest", "vi"].includes(callee.object?.name)
    )
      return;
    const method = callee.property?.name;
    const first = path.node.arguments?.[0];
    if (
      ["mock", "doMock"].includes(method) &&
      ["Literal", "StringLiteral"].includes(first?.type) &&
      typeof first.value === "string"
    ) {
      for (const spelling of [first.value, first.value.replace(/^node:/, "")]) {
        if (method === "mock") mocked.add(spelling);
        if (method === "doMock") doMocked.add(spelling);
      }
    }
    if (["resetModules", "isolateModules", "doMock"].includes(method)) {
      hasModuleReset = true;
    }
    if (isModuleMockingCall(path.node)) {
      hasModuleMocking = true;
    }
  });
  const isBarePackageSpecifier = (specifier: string): boolean =>
    !specifier.startsWith(".") &&
    !specifier.startsWith("/") &&
    !specifier.startsWith("node:");
  const convertibleRequireStatement = (statement: any): boolean => {
    if (
      statement?.type !== "VariableDeclaration" ||
      statement.kind !== "const" ||
      statement.declarations?.length !== 1
    ) {
      return false;
    }
    const declarator = statement.declarations[0];
    const init = declarator?.init;
    if (
      declarator.id?.type !== "Identifier" ||
      init?.type !== "CallExpression" ||
      !isIdentifier(init.callee, "require") ||
      init.arguments?.length !== 1
    ) {
      return false;
    }
    const argument = init.arguments[0];
    return (
      ["Literal", "StringLiteral"].includes(argument?.type) &&
      typeof argument.value === "string" &&
      isBarePackageSpecifier(argument.value) &&
      !isBuiltinSpecifier(argument.value)
    );
  };
  let staticImportCount = 0;
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (!isIdentifier(node.callee, "require")) return;
    if (path.scope?.lookup("require") != null) return;
    const argument = node.arguments?.[0];
    const moduleName =
      ["Literal", "StringLiteral"].includes(argument?.type) &&
      typeof argument.value === "string"
        ? argument.value
        : null;
    const fn = nearestEnclosingFunction(path);
    let inClassFieldOrStaticBlock = false;
    for (
      let current = path.parent;
      current != null && current !== fn;
      current = current.parent
    ) {
      if (
        [
          "ClassProperty",
          "PropertyDefinition",
          "ClassPrivateProperty",
          "StaticBlock",
        ].includes(current.node?.type)
      ) {
        inClassFieldOrStaticBlock = true;
        break;
      }
    }
    if (inClassFieldOrStaticBlock) {
      ctx.pattern = true;
      ctx.blocked.push(
        "require inside a synchronous function requires manual conversion",
      );
      return;
    }
    const builtinBase = moduleName?.replace(/^node:/, "");
    const moduleIsBuiltin =
      moduleName !== null &&
      (isBuiltin(moduleName) ||
        (builtinBase !== undefined &&
          (isBuiltin(builtinBase) || builtinModules.includes(builtinBase))));
    const isMocked =
      moduleName !== null &&
      (mocked.has(moduleName) || mocked.has(builtinBase ?? ""));
    const isDoMocked =
      moduleName !== null &&
      (doMocked.has(moduleName) || doMocked.has(builtinBase ?? ""));
    if (moduleIsBuiltin && !isMocked && (!isDoMocked || fn === null)) return;
    ctx.pattern = true;
    const convertToAwait = () => {
      node.callee = { type: "Import" };
      path.replace({ type: "AwaitExpression", argument: node } as any);
    };
    const topLevelDeclarator =
      fn === null && path.parent?.node?.type === "VariableDeclarator"
        ? path.parent
        : null;
    const topLevelDeclaration = topLevelDeclarator?.parent;
    const topLevelStatementIndex =
      topLevelDeclaration?.parent?.node === program
        ? program.body.indexOf(topLevelDeclaration.node)
        : -1;
    if (
      fn === null &&
      moduleName !== null &&
      isBarePackageSpecifier(moduleName) &&
      mocked.size === 0 &&
      doMocked.size === 0 &&
      !hasModuleReset &&
      !hasModuleMocking &&
      topLevelDeclarator !== null &&
      topLevelDeclaration != null &&
      topLevelDeclaration.node?.type === "VariableDeclaration" &&
      topLevelDeclaration.node.kind === "const" &&
      topLevelDeclaration.node.declarations?.length === 1 &&
      topLevelDeclaration.node.declarations[0] === topLevelDeclarator.node &&
      topLevelDeclarator.node.init === node &&
      node.arguments?.length === 1 &&
      topLevelDeclarator.node.id?.type === "Identifier" &&
      topLevelStatementIndex !== -1 &&
      program.body
        .slice(0, topLevelStatementIndex)
        .every(
          (statement: any) =>
            statement?.type === "ImportDeclaration" ||
            convertibleRequireStatement(statement),
        )
    ) {
      const importDeclaration = j.importDeclaration(
        [j.importDefaultSpecifier(identifier(topLevelDeclarator.node.id.name))],
        literal(moduleName),
      );
      transferComments(topLevelDeclaration.node, importDeclaration);
      topLevelDeclaration.replace(importDeclaration);
      return;
    }
    if (fn === null || fn.node.async === true) {
      convertToAwait();
      return;
    }
    const callbackKind = requireCallbackInfo(fn).kind;
    if (
      callbackKind !== null &&
      fn.node.generator !== true &&
      (callbackKind !== "plain" || (fn.node.params ?? []).length === 0)
    ) {
      convertToAwait();
      fn.node.async = true;
      return;
    }
    const declarator =
      path.parent?.node?.type === "VariableDeclarator" ? path.parent : null;
    const declaration = declarator?.parent;
    const isBarePackage =
      moduleName !== null &&
      !moduleName.startsWith(".") &&
      !moduleName.startsWith("/") &&
      !moduleName.startsWith("node:");
    const directStatement =
      declaration != null && declaration.parent?.node === fn.node.body;
    const singleConst =
      declaration?.node?.type === "VariableDeclaration" &&
      declaration.node.kind === "const" &&
      declaration.node.declarations?.length === 1;
    const id = declarator?.node?.id;
    const validIdentifier = id?.type === "Identifier";
    const validObjectPattern =
      id?.type === "ObjectPattern" &&
      (id.properties ?? []).length > 0 &&
      (id.properties ?? []).every(
        (property: any) =>
          property?.type === "ObjectProperty" &&
          property.computed !== true &&
          property.key?.type === "Identifier" &&
          property.value?.type === "Identifier",
      );
    if (
      isBarePackage &&
      !isMocked &&
      !hasModuleReset &&
      !requireInsideExpect(path, fn) &&
      directStatement &&
      singleConst &&
      (validIdentifier || validObjectPattern) &&
      moduleName !== null
    ) {
      const localNames: [string, string][] =
        id.type === "Identifier"
          ? [["*", id.name]]
          : id.properties.map((property: any) => [
              property.key.name,
              property.value.name,
            ]);
      const declaredElsewhere = (name: string): boolean => {
        let count = 0;
        const addPattern = (pattern: any) => {
          if (pattern?.type === "Identifier" && pattern.name === name)
            count += 1;
          if (pattern?.type === "ObjectPattern") {
            for (const property of pattern.properties ?? []) {
              if (
                property?.value?.type === "Identifier" &&
                property.value.name === name
              )
                count += 1;
            }
          }
        };
        root.find(j.ImportDeclaration).forEach((importPath: any) => {
          for (const specifier of importPath.node.specifiers ?? []) {
            if (specifier.local?.name === name) count += 1;
          }
        });
        root.find(j.VariableDeclarator).forEach((declaratorPath: any) => {
          addPattern(declaratorPath.node.id);
        });
        root.find(j.Function).forEach((functionPath: any) => {
          if (functionPath.node.id?.name === name) count += 1;
          for (const parameter of functionPath.node.params ?? [])
            addPattern(parameter);
        });
        return count !== 1;
      };
      const isInsideNode = (path: any, container: any): boolean => {
        for (let current = path; current != null; current = current.parent) {
          if (current.node === container) return true;
        }
        return false;
      };
      const isNonReferenceIdentifier = (path: any): boolean => {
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
          ].includes(parent?.type) &&
            parent.id === path.node)
        );
      };
      const usedOutsideBindingScope = (name: string): boolean => {
        let outside = false;
        root.find(j.Identifier, { name }).forEach((identifierPath: any) => {
          if (
            outside ||
            isInsideNode(identifierPath, id) ||
            isNonReferenceIdentifier(identifierPath)
          ) {
            return;
          }
          if (!isInsideNode(identifierPath, fn.node.body)) {
            outside = true;
          }
        });
        return outside;
      };
      const hasInvalidNamespaceUse = (name: string): boolean => {
        let invalid = false;
        root.find(j.Identifier, { name }).forEach((identifierPath: any) => {
          const parent = identifierPath.parent?.node;
          const grandparent = identifierPath.parent?.parent?.node;
          if (
            (parent?.type === "CallExpression" ||
              parent?.type === "NewExpression") &&
            parent.callee === identifierPath.node
          ) {
            invalid = true;
          }
          if (
            parent?.type === "MemberExpression" &&
            parent.object === identifierPath.node &&
            grandparent?.type === "AssignmentExpression" &&
            grandparent.left === parent
          ) {
            invalid = true;
          }
          if (
            parent?.type === "AssignmentExpression" &&
            parent.left === identifierPath.node
          ) {
            invalid = true;
          }
        });
        return invalid;
      };
      if (
        (id.type !== "Identifier" || !hasInvalidNamespaceUse(id.name)) &&
        localNames.every(
          ([, local]) =>
            !declaredElsewhere(local) && !usedOutsideBindingScope(local),
        )
      ) {
        const specifiers =
          id.type === "Identifier"
            ? [j.importNamespaceSpecifier(identifier(id.name))]
            : id.properties.map((property: any) =>
                j.importSpecifier(
                  identifier(property.key.name),
                  identifier(property.value.name),
                ),
              );
        const importDeclaration = j.importDeclaration(
          specifiers,
          literal(moduleName),
        );
        transferComments(declaration.node, importDeclaration);
        program.body.splice(staticImportCount, 0, importDeclaration);
        staticImportCount += 1;
        declaration.prune();
        return;
      }
    }
    ctx.blocked.push(
      "require inside a synchronous function requires manual conversion",
    );
  });
}
