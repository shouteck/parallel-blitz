/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/restrict-plus-operands, @typescript-eslint/no-unnecessary-condition -- jscodeshift and TypeScript AST nodes are untyped here */
import path from "node:path";
import fs from "node:fs/promises";
import jscodeshift from "jscodeshift";
import type * as core from "jscodeshift";
import {
  canonicalBuiltin,
  isBuiltinSpecifier,
  isTypeScriptTransformFile,
} from "./text-transform.js";
import { patchOptionalCatchBindings } from "./optional-catch.js";

const tsParser = jscodeshift.withParser("ts");
const tsxParser = jscodeshift.withParser("tsx");
const RESOLUTION_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];

function parserFor(filePath: string): any {
  return [".tsx", ".jsx"].includes(path.posix.extname(filePath))
    ? tsxParser
    : tsParser;
}

function parseSource(source: string, filePath: string): core.Collection {
  const root = parserFor(filePath)(source) as core.Collection;
  patchOptionalCatchBindings(root);
  return root;
}

function isIdentifier(node: any, name?: string): boolean {
  return (
    node?.type === "Identifier" && (name === undefined || node.name === name)
  );
}

function quoteFor(source: string): string {
  const singles = (source.match(/'/g) ?? []).length;
  const doubles = (source.match(/"/g) ?? []).length;
  return singles > doubles ? "'" : '"';
}

async function resolveModule(
  repoRoot: string,
  importer: string,
  specifier: string,
): Promise<string | null> {
  const base: string = path.resolve(
    path.dirname(path.join(repoRoot, importer)),
    specifier,
  );
  const candidates: string[] = [base];
  for (const extension of RESOLUTION_EXTENSIONS) {
    candidates.push(base + extension);
    candidates.push(path.join(base, `index${extension}`));
  }
  const existing: string[] = [];
  for (const candidate of [...new Set(candidates)]) {
    if (candidate.endsWith(".d.ts")) continue;
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) existing.push(candidate);
    } catch {
      // missing candidate
    }
  }
  return existing.length === 1 ? (existing[0] ?? null) : null;
}

function collectPatternNames(node: any, out: Set<string>): void {
  if (node == null) return;
  if (node.type === "Identifier") {
    out.add(node.name);
    return;
  }
  if (node.type === "RestElement") {
    collectPatternNames(node.argument, out);
    return;
  }
  if (node.type === "AssignmentPattern") {
    collectPatternNames(node.left, out);
    return;
  }
  if (node.type === "TSParameterProperty") {
    collectPatternNames(node.parameter, out);
    return;
  }
  if (node.type === "ArrayPattern") {
    for (const element of node.elements ?? []) {
      collectPatternNames(element, out);
    }
    return;
  }
  if (node.type === "ObjectPattern") {
    for (const property of node.properties ?? []) {
      collectPatternNames(
        property.type === "RestElement" ? property.argument : property.value,
        out,
      );
    }
  }
}

function moduleCanBeCopied(source: string, targetPath: string): boolean {
  let root: core.Collection;
  try {
    root = parseSource(source, targetPath);
  } catch {
    return false;
  }
  const mutableTopLevel = new Set<string>();
  root.find(jscodeshift.VariableDeclaration).forEach((path: any) => {
    if (
      path.parent?.node?.type !== "Program" ||
      !["let", "var"].includes(path.node.kind)
    ) {
      return;
    }
    for (const declaration of path.node.declarations ?? []) {
      collectPatternNames(declaration.id, mutableTopLevel);
    }
  });
  let copyable = true;
  root.find(jscodeshift.ExportNamedDeclaration).forEach((path: any) => {
    const node = path.node;
    if (node.source != null) {
      copyable = false;
      return;
    }
    if (
      node.declaration?.type === "VariableDeclaration" &&
      ["let", "var"].includes(node.declaration.kind)
    ) {
      copyable = false;
    }
    for (const specifier of node.specifiers ?? []) {
      const local = specifier.local ?? specifier.id;
      if (isIdentifier(local) && mutableTopLevel.has(local.name)) {
        copyable = false;
      }
    }
  });
  root.find(jscodeshift.ExportAllDeclaration).forEach(() => {
    copyable = false;
  });
  return copyable;
}

function hasLocalShadow(root: core.Collection, name: string): boolean {
  let shadowed = false;
  const check = (node: any) => {
    const names = new Set<string>();
    collectPatternNames(node, names);
    if (names.has(name)) shadowed = true;
  };
  root.find(jscodeshift.VariableDeclarator).forEach((path: any) => {
    check(path.node.id);
  });
  root.find(jscodeshift.Function).forEach((path: any) => {
    check(path.node.id);
    for (const param of path.node.params ?? []) check(param);
  });
  root.find(jscodeshift.CatchClause).forEach((path: any) => {
    check(path.node.param);
  });
  return shadowed;
}

function onlyWhitespaceOrComments(text: string): boolean {
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    if (/^\s/.test(rest)) {
      index += 1;
      continue;
    }
    if (rest.startsWith("//")) return true;
    if (rest.startsWith("/*")) {
      const end = text.indexOf("*/", index + 2);
      if (end === -1) return false;
      index = end + 2;
      continue;
    }
    return false;
  }
  return true;
}

function importInsertionEnd(source: string, importEnd: number): number {
  const newline = source.indexOf("\n", importEnd);
  let lineEnd = newline === -1 ? source.length : newline;
  if (lineEnd > 0 && source[lineEnd - 1] === "\r") lineEnd -= 1;
  return onlyWhitespaceOrComments(source.slice(importEnd, lineEnd))
    ? lineEnd
    : importEnd;
}

function indexFromLocation(source: string, location: any): number | null {
  if (
    typeof location?.line !== "number" ||
    typeof location?.column !== "number"
  ) {
    return null;
  }
  let index = 0;
  for (let line = 1; line < location.line; line += 1) {
    const newline = source.indexOf("\n", index);
    if (newline === -1) return null;
    index = newline + 1;
  }
  return index + location.column;
}

function assignmentHitsBinding(
  node: any,
  bindingName: string,
  namespace: boolean,
): boolean {
  const target = node.type === "UpdateExpression" ? node.argument : node.left;
  if (isIdentifier(target, bindingName)) return true;
  return (
    namespace &&
    target?.type === "MemberExpression" &&
    target.computed !== true &&
    isIdentifier(target.object, bindingName) &&
    isIdentifier(target.property)
  );
}

function ensureViImport(source: string, eol: string): string {
  const valueImport =
    /^import\s*\{([^}\n]*)\}\s*from\s*(["'])vitest\2;?[ \t]*$/m.exec(source);
  if (valueImport !== null) {
    const names = (valueImport[1] ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    if (!names.some((name) => name === "vi" || name.endsWith(" as vi"))) {
      names.push("vi");
      names.sort((a, b) => a.localeCompare(b));
      const quoteChar = valueImport[2] ?? '"';
      const replacement = `import { ${names.join(", ")} } from ${quoteChar}vitest${quoteChar};`;
      return (
        source.slice(0, valueImport.index) +
        replacement +
        source.slice(valueImport.index + valueImport[0].length)
      );
    }
    return source;
  }
  const quote = quoteFor(source);
  const line = `import { vi } from ${quote}vitest${quote};`;
  return line + eol + source;
}

function builtinRequireSpecifier(node: any): string | null {
  const expression = node?.type === "TSAsExpression" ? node.expression : node;
  if (
    expression?.type !== "CallExpression" ||
    !isIdentifier(expression.callee, "require")
  ) {
    return null;
  }
  const specifierNode = expression.arguments?.[0];
  if (
    !["Literal", "StringLiteral"].includes(specifierNode?.type) ||
    typeof specifierNode.value !== "string" ||
    !isBuiltinSpecifier(specifierNode.value)
  ) {
    return null;
  }
  return specifierNode.value;
}

function isSpyOrReplacePropertyCall(node: any): boolean {
  const callee = node?.callee;
  return (
    node?.type === "CallExpression" &&
    callee?.type === "MemberExpression" &&
    callee.computed !== true &&
    isIdentifier(callee.object, "vi") &&
    isIdentifier(callee.property) &&
    ["spyOn", "replaceProperty"].includes(callee.property.name)
  );
}

export function rewriteBuiltinRequireSpies(
  source: string,
  relativePath: string,
): string {
  let root: core.Collection;
  try {
    root = parseSource(source, relativePath);
  } catch {
    return source;
  }

  const namespaceImports: {
    specifier: string;
    name: string;
  }[] = [];
  const importEnds: number[] = [];
  root.find(jscodeshift.ImportDeclaration).forEach((path: any) => {
    const node = path.node;
    const end = indexFromLocation(source, node.loc?.end);
    if (end !== null) importEnds.push(end);
    if (node.importKind === "type" || typeof node.source?.value !== "string") {
      return;
    }
    for (const specifier of node.specifiers ?? []) {
      if (
        specifier.type === "ImportNamespaceSpecifier" &&
        specifier.importKind !== "type" &&
        isIdentifier(specifier.local)
      ) {
        namespaceImports.push({
          specifier: node.source.value,
          name: specifier.local.name,
        });
      }
    }
  });
  if (namespaceImports.length === 0 || importEnds.length === 0) return source;
  const shadowedImports = new Set(
    namespaceImports
      .filter((imported) => hasLocalShadow(root, imported.name))
      .map((imported) => imported.name),
  );

  const replacements: {
    start: number;
    end: number;
    name: string;
  }[] = [];
  const rewrittenImports = new Map<string, (typeof namespaceImports)[number]>();
  root.find(jscodeshift.CallExpression).forEach((path: any) => {
    const node = path.node;
    if (!isSpyOrReplacePropertyCall(node)) return;
    const argument = node.arguments?.[0];
    const requiredSpecifier = builtinRequireSpecifier(argument);
    if (requiredSpecifier === null) return;
    const imported = namespaceImports.find(
      (candidate) =>
        canonicalBuiltin(candidate.specifier) ===
        canonicalBuiltin(requiredSpecifier),
    );
    if (imported === undefined || shadowedImports.has(imported.name)) return;
    const start = indexFromLocation(source, argument.loc?.start);
    const end = indexFromLocation(source, argument.loc?.end);
    if (start === null || end === null) return;
    replacements.push({ start, end, name: imported.name });
    rewrittenImports.set(imported.specifier, imported);
  });
  if (replacements.length === 0) return source;

  const existingMockSpecifiers = new Set<string>();
  root.find(jscodeshift.CallExpression).forEach((path: any) => {
    const callee = path.node.callee;
    if (
      callee?.type === "MemberExpression" &&
      callee.computed !== true &&
      isIdentifier(callee.object, "vi") &&
      isIdentifier(callee.property) &&
      ["mock", "doMock", "unmock"].includes(callee.property.name) &&
      ["Literal", "StringLiteral"].includes(path.node.arguments?.[0]?.type) &&
      typeof path.node.arguments[0].value === "string"
    ) {
      existingMockSpecifiers.add(path.node.arguments[0].value);
    }
  });

  const insertions: string[] = [];
  const insertedSpecifiers = new Set<string>();
  for (const imported of namespaceImports) {
    if (
      rewrittenImports.get(imported.specifier) !== imported ||
      insertedSpecifiers.has(imported.specifier) ||
      existingMockSpecifiers.has(imported.specifier)
    ) {
      continue;
    }
    insertedSpecifiers.add(imported.specifier);
    const quote = quoteFor(source);
    const escaped = imported.specifier.split(quote).join("\\" + quote);
    const typeArguments = isTypeScriptTransformFile(relativePath)
      ? "<object>"
      : "";
    insertions.push(
      `vi.mock(${quote}${escaped}${quote}, async (importOriginal) => ({ ...(await importOriginal${typeArguments}()) }));`,
    );
  }

  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const edits: { start: number; end: number; text: string }[] =
    replacements.map((replacement) => ({
      start: replacement.start,
      end: replacement.end,
      text: replacement.name,
    }));
  if (insertions.length > 0) {
    const lastImportEnd = importInsertionEnd(
      source,
      importEnds.reduce((maximum, end) => Math.max(maximum, end), 0),
    );
    edits.push({
      start: lastImportEnd,
      end: lastImportEnd,
      text: eol + eol + insertions.join(eol),
    });
  }
  edits.sort((left, right) => right.start - left.start);
  let output = source;
  for (const edit of edits) {
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  }
  return ensureViImport(output, eol);
}

export async function addWritableImportCopies(
  source: string,
  repoRoot: string,
  relativePath: string,
): Promise<string> {
  let root: core.Collection;
  try {
    root = parseSource(source, relativePath);
  } catch {
    return source;
  }

  const imports: {
    specifier: string;
    bindings: { name: string; namespace: boolean }[];
    end: number;
  }[] = [];
  const importEnds: number[] = [];
  root.find(jscodeshift.ImportDeclaration).forEach((path: any) => {
    const node = path.node;
    const end = indexFromLocation(source, node.loc?.end);
    if (end !== null) importEnds.push(end);
    if (
      node.importKind === "type" ||
      typeof node.source?.value !== "string" ||
      !node.source.value.startsWith(".") ||
      end === null
    ) {
      return;
    }
    const bindings: { name: string; namespace: boolean }[] = [];
    for (const specifier of node.specifiers ?? []) {
      if (specifier.type === "ImportNamespaceSpecifier") {
        bindings.push({ name: specifier.local.name, namespace: true });
      } else if (
        ["ImportDefaultSpecifier", "ImportSpecifier"].includes(
          specifier.type,
        ) &&
        specifier.importKind !== "type"
      ) {
        bindings.push({ name: specifier.local.name, namespace: false });
      }
    }
    if (bindings.length > 0) {
      imports.push({ specifier: node.source.value, bindings, end });
    }
  });
  if (imports.length === 0 || importEnds.length === 0) return source;

  const needed = new Map<string, { end: number }>();
  for (const imported of imports) {
    let assigned = false;
    for (const binding of imported.bindings) {
      if (hasLocalShadow(root, binding.name)) continue;
      root.find(jscodeshift.AssignmentExpression).forEach((path: any) => {
        if (assignmentHitsBinding(path.node, binding.name, binding.namespace)) {
          assigned = true;
        }
      });
      root.find(jscodeshift.UpdateExpression).forEach((path: any) => {
        if (assignmentHitsBinding(path.node, binding.name, binding.namespace)) {
          assigned = true;
        }
      });
    }
    if (assigned) needed.set(imported.specifier, { end: imported.end });
  }
  if (needed.size === 0) return source;

  const mockedSpecifiers = new Set<string>();
  root.find(jscodeshift.CallExpression).forEach((path: any) => {
    const callee = path.node.callee;
    if (
      callee?.type === "MemberExpression" &&
      isIdentifier(callee.object, "vi") &&
      isIdentifier(callee.property) &&
      ["mock", "doMock", "unmock"].includes(callee.property.name) &&
      typeof path.node.arguments?.[0]?.value === "string"
    ) {
      mockedSpecifiers.add(path.node.arguments[0].value);
    }
  });
  const mockedTargets = new Set<string>();
  for (const specifier of mockedSpecifiers) {
    if (!specifier.startsWith(".")) continue;
    const target = await resolveModule(repoRoot, relativePath, specifier);
    if (target !== null) mockedTargets.add(path.normalize(target));
  }

  const insertions: string[] = [];
  for (const [specifier] of needed) {
    const target = await resolveModule(repoRoot, relativePath, specifier);
    if (target === null) continue;
    if (mockedTargets.has(path.normalize(target))) continue;
    const targetSource = await fs.readFile(target, "utf8").catch(() => null);
    if (
      targetSource === null ||
      !moduleCanBeCopied(targetSource, path.basename(target))
    ) {
      continue;
    }
    const quote = quoteFor(source);
    const escaped = specifier.split(quote).join("\\" + quote);
    const typeArguments = isTypeScriptTransformFile(relativePath)
      ? "<object>"
      : "";
    insertions.push(
      `vi.mock(${quote}${escaped}${quote}, async (importOriginal) => ({ ...(await importOriginal${typeArguments}()) }));`,
    );
  }
  if (insertions.length === 0) return source;

  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lastImportEnd = importInsertionEnd(
    source,
    importEnds.reduce((maximum, end) => Math.max(maximum, end), 0),
  );
  const grouped = insertions.join(eol);
  let output =
    source.slice(0, lastImportEnd) +
    eol +
    eol +
    grouped +
    source.slice(lastImportEnd);
  output = ensureViImport(output, eol);
  return output;
}
