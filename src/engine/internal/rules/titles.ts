/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import type * as core from "jscodeshift";
import {
  casePreservingVitest,
  isIdentifier,
  j,
  jestWordBoundary,
  scanJestWordMentionIndexes,
  type TransformContext,
} from "./shared.js";

function unwrapEachTable(node: any): any {
  while (
    [
      "TSAsExpression",
      "TSSatisfiesExpression",
      "ParenthesizedExpression",
    ].includes(node?.type)
  ) {
    node = node.expression;
  }
  return node;
}

function titleText(
  node: any,
): { value: string; raw?: string; cooked?: boolean } | null {
  if (node?.type === "StringLiteral" || node?.type === "Literal") {
    return typeof node.value === "string"
      ? { value: node.value, raw: node.extra?.raw ?? node.raw }
      : null;
  }
  if (
    node?.type === "TemplateLiteral" &&
    (node.expressions ?? []).length === 0 &&
    node.quasis?.length === 1
  ) {
    const quasi = node.quasis[0];
    return {
      value: quasi.value?.cooked ?? quasi.value?.raw,
      raw: quasi.value?.raw,
      cooked: true,
    };
  }
  return null;
}

function hasBareVitestWord(text: string): boolean {
  for (let index = 0; index + 6 <= text.length; index += 1) {
    if (
      text.slice(index, index + 6).toLowerCase() === "vitest" &&
      jestWordBoundary(text[index - 1]) &&
      jestWordBoundary(text[index + 6])
    ) {
      return true;
    }
  }
  return false;
}

function jestWordMentionIndexes(text: string): readonly number[] {
  if (hasBareVitestWord(text)) return [];
  return scanJestWordMentionIndexes(text);
}

function rewriteJestWordText(text: string): {
  readonly rewritten: string;
  readonly count: number;
} {
  const mentions = jestWordMentionIndexes(text);
  if (mentions.length === 0) return { rewritten: text, count: 0 };
  let rewritten = "";
  let offset = 0;
  for (const index of mentions) {
    const word = text.slice(index, index + 4);
    rewritten += text.slice(offset, index);
    rewritten += casePreservingVitest(word) ?? word;
    offset = index + 4;
  }
  rewritten += text.slice(offset);
  return { rewritten, count: mentions.length };
}

function scanPrettyTitle(text: string): {
  columns: number[];
  rewritten: string;
} {
  const columns: number[] = [];
  let rewritten = "";
  let argument = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "%" || index + 1 >= text.length) {
      rewritten += text[index] ?? "";
      continue;
    }
    const token = text[index + 1] ?? "";
    if (token === "%" || token === "#") {
      rewritten += `%${token}`;
      index += 1;
      continue;
    }
    if (/[A-Za-z]/.test(token)) {
      if (token === "p") columns.push(argument);
      rewritten += token === "p" ? "%j" : `%${token}`;
      argument += 1;
      index += 1;
      continue;
    }
    rewritten += text[index] ?? "";
  }
  return { columns, rewritten };
}

function sameColumns(left: number[], right: number[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function finiteNumber(node: any): boolean {
  if (
    node?.type === "NumericLiteral" ||
    (node?.type === "Literal" && typeof node.value === "number")
  ) {
    return Number.isFinite(node.value);
  }
  if (
    node?.type === "UnaryExpression" &&
    node.operator === "-" &&
    (node.argument?.type === "NumericLiteral" ||
      (node.argument?.type === "Literal" &&
        typeof node.argument.value === "number"))
  ) {
    return node.argument.value !== 0 && Number.isFinite(node.argument.value);
  }
  return false;
}

function primitiveJsonSafe(node: any, allowUndefined: boolean): boolean {
  if (node == null) return allowUndefined;
  if (
    node.type === "StringLiteral" ||
    (node.type === "Literal" && typeof node.value === "string")
  )
    return true;
  if (node.type === "TemplateLiteral" && (node.expressions ?? []).length === 0)
    return true;
  if (finiteNumber(node)) return true;
  if (
    node.type === "BooleanLiteral" ||
    (node.type === "Literal" && typeof node.value === "boolean")
  )
    return true;
  if (
    node.type === "NullLiteral" ||
    (node.type === "Literal" && node.value === null)
  )
    return true;
  return (
    allowUndefined && node.type === "Identifier" && node.name === "undefined"
  );
}

function numberConstantMember(node: any, properties: string[]): boolean {
  return (
    node?.type === "MemberExpression" &&
    node.computed !== true &&
    isIdentifier(node.object, "Number") &&
    isIdentifier(node.property) &&
    properties.includes(node.property.name)
  );
}

function infinityPrimitive(node: any): boolean {
  if (node?.type === "Identifier" && node.name === "Infinity") return true;
  if (numberConstantMember(node, ["POSITIVE_INFINITY", "NEGATIVE_INFINITY"])) {
    return true;
  }
  return (
    node?.type === "UnaryExpression" &&
    ["+", "-"].includes(node.operator) &&
    infinityPrimitive(node.argument)
  );
}

function nonFinitePrimitiveJsonSafe(node: any): boolean {
  if (node?.type === "Identifier" && node.name === "NaN") return true;
  if (numberConstantMember(node, ["NaN"])) return true;
  if (infinityPrimitive(node)) return true;
  return (
    node?.type === "UnaryExpression" &&
    node.operator === "-" &&
    (node.argument?.type === "NumericLiteral" ||
      (node.argument?.type === "Literal" &&
        typeof node.argument.value === "number")) &&
    node.argument.value === 0
  );
}

function jsonSafeEachValue(node: any): boolean {
  if (primitiveJsonSafe(node, true)) return true;
  if (node?.type === "ArrayExpression") {
    return (node.elements ?? []).every(
      (entry: any) => entry != null && primitiveJsonSafe(entry, false),
    );
  }
  if (node?.type === "ObjectExpression") {
    return (node.properties ?? []).every((entry: any) => {
      if (entry?.type !== "ObjectProperty" && entry?.type !== "Property")
        return false;
      if (entry.computed || entry.method || entry.shorthand) return false;
      const key = entry.key;
      if (
        (key?.type === "Identifier" && key.name === "__proto__") ||
        key?.value === "__proto__"
      )
        return false;
      return primitiveJsonSafe(entry.value, false);
    });
  }
  return false;
}

function mixedNonFinitePrimitiveColumn(values: any[]): boolean {
  return (
    values.some((value) => primitiveJsonSafe(value ?? undefined, true)) &&
    values.every(
      (value) =>
        primitiveJsonSafe(value ?? undefined, true) ||
        nonFinitePrimitiveJsonSafe(value ?? undefined),
    )
  );
}

function eachTestBase(node: any): string | null {
  const modifiers: string[] = [];
  let current = node;
  while (current?.type === "MemberExpression") {
    if (current.computed === true || !isIdentifier(current.property)) {
      return null;
    }
    modifiers.push(current.property.name);
    current = current.object;
  }
  if (
    !isIdentifier(current) ||
    !["it", "test", "describe"].includes(current.name)
  ) {
    return null;
  }
  return modifiers.every((name) =>
    ["only", "skip", "concurrent"].includes(name),
  )
    ? current.name
    : null;
}

export function rewritePercentPrettyTitles(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const outer = path.node;
    const inner = outer.callee;
    if (inner?.type !== "CallExpression") return;
    const each = inner.callee;
    if (
      each?.type !== "MemberExpression" ||
      !isIdentifier(each.property, "each") ||
      inner.arguments?.length !== 1
    ) {
      return;
    }
    if (eachTestBase(each.object) === null) return;
    const title = titleText(outer.arguments?.[0]);
    if (
      title === null ||
      !title.value.includes("%p") ||
      /\$(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|#)/.test(title.value)
    ) {
      return;
    }
    const cookedScan = scanPrettyTitle(title.value);
    const columns = cookedScan.columns;
    if (columns.length === 0) return;
    const table = unwrapEachTable(inner.arguments[0]);
    if (
      table?.type !== "ArrayExpression" ||
      (table.elements ?? []).some((row: any) => row?.type === "SpreadElement")
    ) {
      return;
    }
    const rows = table.elements ?? [];
    const arrayRows = rows.filter(
      (row: any) => row?.type === "ArrayExpression",
    ).length;
    if (arrayRows !== 0 && arrayRows !== rows.length) return;
    const valid = columns.every((column: number) => {
      const values = rows.map((row: any) =>
        arrayRows === 0
          ? column === 0
            ? row
            : undefined
          : ((row.elements ?? [])[column] ?? undefined),
      );
      return (
        values.every((value: any) => jsonSafeEachValue(value)) ||
        mixedNonFinitePrimitiveColumn(values)
      );
    });
    if (!valid) return;
    if (title.cooked === true) {
      const quasi = outer.arguments[0].quasis[0];
      const rawScan = scanPrettyTitle(quasi.value.raw);
      if (!sameColumns(rawScan.columns, cookedScan.columns)) return;
      quasi.value.raw = rawScan.rewritten;
      quasi.value.cooked = cookedScan.rewritten;
    } else {
      const node = outer.arguments[0];
      const raw = node.extra?.raw ?? node.raw;
      if (raw !== undefined) {
        const rawScan = scanPrettyTitle(raw);
        if (!sameColumns(rawScan.columns, cookedScan.columns)) return;
        if (node.extra?.raw !== undefined) node.extra.raw = rawScan.rewritten;
        if (node.raw !== undefined) node.raw = rawScan.rewritten;
      }
      node.value = cookedScan.rewritten;
    }
    ctx.eachPrettyTitleRewrites += cookedScan.columns.length;
  });
}

function plainTestBase(node: any): string | null {
  const modifiers: string[] = [];
  let current = node;
  while (current?.type === "MemberExpression") {
    if (current.computed === true || !isIdentifier(current.property)) {
      return null;
    }
    modifiers.push(current.property.name);
    current = current.object;
  }
  if (
    !isIdentifier(current) ||
    !["it", "test", "describe"].includes(current.name)
  ) {
    return null;
  }
  return modifiers.every((name) =>
    ["only", "skip", "todo", "concurrent"].includes(name),
  )
    ? current.name
    : null;
}

function eachTitleTableCall(node: any): boolean {
  const callee =
    node?.type === "CallExpression"
      ? node.callee
      : node?.type === "TaggedTemplateExpression"
        ? node.tag
        : null;
  return (
    callee?.type === "MemberExpression" &&
    isIdentifier(callee.property, "each") &&
    eachTestBase(callee.object) !== null
  );
}

function testTitleCall(node: any): boolean {
  if (plainTestBase(node.callee) !== null) return true;
  if (eachTitleTableCall(node.callee)) return true;
  return (
    node.callee?.type === "MemberExpression" &&
    isIdentifier(node.callee.property) &&
    ["only", "skip"].includes(node.callee.property.name) &&
    eachTitleTableCall(node.callee.object)
  );
}

export function rewriteJestWordsInTitles(
  root: core.Collection,
  ctx: TransformContext,
): void {
  root.find(j.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (!testTitleCall(node)) return;
    const titleNode = node.arguments?.[0];
    const title = titleText(titleNode);
    if (title === null) return;
    const cooked = rewriteJestWordText(title.value);
    if (cooked.count === 0) return;
    if (title.cooked === true) {
      const quasi = titleNode.quasis[0];
      const raw = rewriteJestWordText(quasi.value.raw);
      if (raw.count !== cooked.count) return;
      quasi.value.raw = raw.rewritten;
      quasi.value.cooked = cooked.rewritten;
    } else {
      const rawValue = titleNode.extra?.raw ?? titleNode.raw;
      if (rawValue !== undefined) {
        const raw = rewriteJestWordText(rawValue);
        if (raw.count !== cooked.count) return;
        if (titleNode.extra?.raw !== undefined) {
          titleNode.extra.raw = raw.rewritten;
        }
        if (titleNode.raw !== undefined) titleNode.raw = raw.rewritten;
      }
      titleNode.value = cooked.rewritten;
    }
    ctx.jestWordMentions += cooked.count;
  });
}
