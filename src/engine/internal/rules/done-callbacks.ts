/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import {
  identifier,
  isIdentifier,
  isTypeScriptTransformFile,
  j,
  transferComments,
  type TransformContext,
} from "./shared.js";

function functionBoundary(path: any, boundary: any): any {
  let current = path.parent;
  while (current != null && current.node !== boundary) {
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
      return current.node;
    }
    current = current.parent;
  }
  return boundary;
}

function insideConditional(path: any, boundary: any): boolean {
  let current = path.parent;
  while (current != null && current.node !== boundary) {
    if (
      ["IfStatement", "ConditionalExpression", "SwitchStatement"].includes(
        current.node?.type,
      )
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function doneUsages(callback: any): any[] {
  const usages: any[] = [];
  const parameter = callback.params[0];
  j(callback)
    .find(j.Identifier)
    .forEach((identifierPath: any) => {
      if (
        identifierPath.node.name !== "done" ||
        identifierPath.node === parameter ||
        identifierPath.scope?.lookup("done")?.node !== callback
      ) {
        return;
      }
      const parent = identifierPath.parent?.node;
      const isCall =
        parent?.type === "CallExpression" &&
        parent.callee === identifierPath.node;
      usages.push({
        path: identifierPath,
        isCall,
        argumentCount: isCall ? (parent.arguments ?? []).length : 0,
        nested: functionBoundary(identifierPath, callback) !== callback,
        conditional: insideConditional(identifierPath, callback),
      });
    });
  return usages;
}

function doneHelperDeclaration(typed: boolean): any {
  const errorParameter = identifier("error");
  if (typed) {
    errorParameter.optional = true;
    errorParameter.typeAnnotation = {
      type: "TSTypeAnnotation",
      typeAnnotation: { type: "TSUnknownKeyword" },
    };
  }
  const call = (name: string, args: any[]): Record<string, unknown> => ({
    type: "ExpressionStatement",
    expression: {
      type: "CallExpression",
      callee: identifier(name),
      arguments: args,
    },
  });
  return {
    type: "VariableDeclaration",
    kind: "const",
    declarations: [
      {
        type: "VariableDeclarator",
        id: identifier("done"),
        init: {
          type: "ArrowFunctionExpression",
          id: null,
          generator: false,
          async: false,
          params: [errorParameter],
          body: {
            type: "BlockStatement",
            body: [
              {
                type: "IfStatement",
                test: {
                  type: "BinaryExpression",
                  operator: "!==",
                  left: identifier("error"),
                  right: identifier("undefined"),
                },
                consequent: {
                  type: "BlockStatement",
                  body: [call("reject", [identifier("error")])],
                },
                alternate: {
                  type: "BlockStatement",
                  body: [call("resolve", [])],
                },
              },
            ],
          },
        },
      },
    ],
  } as any;
}

function wrapDoneCallback(
  callback: any,
  statements: readonly any[],
  typed: boolean,
): void {
  const helper = doneHelperDeclaration(typed);
  transferComments(callback.params?.[0], helper.declarations[0].init);
  const executor = {
    type: "ArrowFunctionExpression",
    id: null,
    generator: false,
    async: false,
    params: [identifier("resolve"), identifier("reject")],
    body: {
      type: "BlockStatement",
      body: [helper, ...statements],
    },
  } as any;
  const promise = {
    type: "NewExpression",
    callee: identifier("Promise"),
    arguments: [executor],
  } as any;
  if (typed) {
    promise.typeParameters = {
      type: "TSTypeParameterInstantiation",
      params: [{ type: "TSVoidKeyword" }],
    };
  }
  callback.params = [];
  callback.body = {
    type: "BlockStatement",
    body: [{ type: "ReturnStatement", argument: promise }],
  };
  callback.expression = false;
}

export function rewriteDoneCallbacks(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (
      !isIdentifier(node.callee) ||
      ![
        "afterAll",
        "afterEach",
        "beforeAll",
        "beforeEach",
        "it",
        "test",
      ].includes(node.callee.name)
    )
      return;
    const callback = node.arguments.find((argument: any) =>
      ["ArrowFunctionExpression", "FunctionExpression"].includes(
        argument?.type,
      ),
    );
    if (
      callback?.params?.length !== 1 ||
      !isIdentifier(callback.params[0], "done") ||
      callback.body?.type !== "BlockStatement"
    )
      return;
    const body = callback.body.body;
    const final = body[body.length - 1];
    const finalIsDone =
      final?.type === "ExpressionStatement" &&
      final.expression?.type === "CallExpression" &&
      isIdentifier(final.expression.callee, "done") &&
      final.expression.arguments.length === 0;
    const usages = doneUsages(callback);
    if (callback.async === true || usages.length === 0) {
      ctx.blocked.push("done callback requires manual promise conversion");
      return;
    }
    if (finalIsDone && usages.length === 1 && usages[0]?.isCall === true) {
      callback.params = [];
      const removed = body.pop();
      const target = body[body.length - 1] ?? callback.body;
      transferComments(removed, target);
      ctx.pattern = true;
      return;
    }
    wrapDoneCallback(
      callback,
      [...body],
      isTypeScriptTransformFile(ctx.filePath),
    );
    ctx.pattern = true;
  });
}
