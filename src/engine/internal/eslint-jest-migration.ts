/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-non-null-assertion, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
import jscodeshift from "jscodeshift";
import type * as core from "jscodeshift";
import { Refusal } from "../../contracts/index.js";

const j = jscodeshift.withParser("tsx");
const JEST_ESLINT_PLUGIN = "eslint-plugin-jest";
const PRESET_NAMES = new Set(["flat/recommended", "flat/style", "flat/all"]);

// Pinned to 1.6.27: 1.6.28 raised its optional typescript peer to >=6.0.0, so npm
// refuses to install it next to TypeScript 5 (convert-units uses ^5.9.3). 1.6.27
// accepts typescript >=5.0.0 and has the same 82 rules and env globals as 1.6.28.
export const VITEST_ESLINT_PLUGIN_VERSION = "1.6.27";

// Generated once from @vitest/eslint-plugin 1.6.28 (identical in 1.6.27) with:
// node --input-type=module -e "import plugin from '@vitest/eslint-plugin'; console.log(JSON.stringify(Object.keys(plugin.rules).sort(), null, 2))"
export const VITEST_ESLINT_RULE_NAMES = [
  "consistent-each-for",
  "consistent-test-filename",
  "consistent-test-it",
  "consistent-vitest-vi",
  "expect-expect",
  "hoisted-apis-on-top",
  "max-expects",
  "max-nested-describe",
  "no-alias-methods",
  "no-commented-out-tests",
  "no-conditional-expect",
  "no-conditional-in-test",
  "no-conditional-tests",
  "no-disabled-tests",
  "no-done-callback",
  "no-duplicate-hooks",
  "no-focused-tests",
  "no-hooks",
  "no-identical-title",
  "no-import-node-test",
  "no-importing-vitest-globals",
  "no-interpolation-in-snapshots",
  "no-large-snapshots",
  "no-mocks-import",
  "no-restricted-matchers",
  "no-restricted-vi-methods",
  "no-standalone-expect",
  "no-test-prefixes",
  "no-test-return-statement",
  "no-unneeded-async-expect-function",
  "padding-around-after-all-blocks",
  "padding-around-after-each-blocks",
  "padding-around-all",
  "padding-around-before-all-blocks",
  "padding-around-before-each-blocks",
  "padding-around-describe-blocks",
  "padding-around-expect-groups",
  "padding-around-test-blocks",
  "prefer-called-exactly-once-with",
  "prefer-called-once",
  "prefer-called-times",
  "prefer-called-with",
  "prefer-comparison-matcher",
  "prefer-describe-function-title",
  "prefer-each",
  "prefer-equality-matcher",
  "prefer-expect-assertions",
  "prefer-expect-resolves",
  "prefer-expect-type-of",
  "prefer-hooks-in-order",
  "prefer-hooks-on-top",
  "prefer-import-in-mock",
  "prefer-importing-vitest-globals",
  "prefer-lowercase-title",
  "prefer-mock-promise-shorthand",
  "prefer-mock-return-shorthand",
  "prefer-snapshot-hint",
  "prefer-spy-on",
  "prefer-strict-boolean-matchers",
  "prefer-strict-equal",
  "prefer-to-be",
  "prefer-to-be-falsy",
  "prefer-to-be-object",
  "prefer-to-be-truthy",
  "prefer-to-contain",
  "prefer-to-have-been-called-times",
  "prefer-to-have-length",
  "prefer-todo",
  "prefer-vi-mocked",
  "require-awaited-expect-poll",
  "require-hook",
  "require-local-test-context-for-concurrent-snapshots",
  "require-mock-type-parameters",
  "require-test-timeout",
  "require-to-throw-message",
  "require-top-level-describe",
  "unbound-method",
  "valid-describe-callback",
  "valid-expect",
  "valid-expect-in-promise",
  "valid-title",
  "warn-todo",
] as const;

export const ESLINT_JEST_RULE_REGISTRY = {
  vitestPluginVersion: VITEST_ESLINT_PLUGIN_VERSION,
  vitestRuleNames: VITEST_ESLINT_RULE_NAMES,
  renames: {
    "prefer-importing-jest-globals": "prefer-importing-vitest-globals",
    "prefer-jest-mocked": "prefer-vi-mocked",
  },
  noEquivalent: {
    "no-confusing-set-timeout": "no @vitest/eslint-plugin equivalent",
    "no-deprecated-functions":
      "checks Jest API deprecations; Vitest has its own API",
    "no-error-equal": "no @vitest/eslint-plugin equivalent",
    "no-export": "no @vitest/eslint-plugin equivalent",
    "no-jasmine-globals": "Jasmine globals do not exist in Vitest",
    "no-restricted-jest-methods": "no exact @vitest/eslint-plugin equivalent",
    "no-unnecessary-assertion": "no @vitest/eslint-plugin equivalent",
    "no-untyped-mock-factory": "no exact @vitest/eslint-plugin equivalent",
    "prefer-ending-with-an-expect": "no @vitest/eslint-plugin equivalent",
    "prefer-to-have-been-called": "no @vitest/eslint-plugin equivalent",
    "valid-expect-with-promise": "no @vitest/eslint-plugin equivalent",
    "valid-mock-module-path": "no @vitest/eslint-plugin equivalent",
  },
} as const;

export interface EslintJestMigrationInput {
  readonly file: string;
  readonly source: string;
  readonly jestPresets: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
}

export interface EslintJestMigrationResult {
  readonly source: string;
  readonly carried: string[];
  readonly dropped: { rule: string; reason: string }[];
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

interface ModuleReference {
  readonly kind: "import" | "require" | "dynamic-import" | "reexport";
  readonly path: any;
  readonly node: any;
}

interface BindingInfo {
  readonly name: string;
  readonly localNode: any;
  readonly moduleNode: any;
  readonly scope: any;
}

interface VitestConfigIgnoreTarget {
  readonly propertyNode: any;
  readonly arrayNode: any;
}

const VITEST_RULE_NAME_SET: ReadonlySet<string> = new Set(
  VITEST_ESLINT_RULE_NAMES,
);

function refuse(file: string, why: string): never {
  throw new Refusal("unsupported-config", `${file}: ${why}`);
}

function nodeStart(node: any): number {
  if (typeof node?.start !== "number") {
    throw new Error("parser did not provide a node start position");
  }
  return node.start;
}

function nodeEnd(node: any): number {
  if (typeof node?.end !== "number") {
    throw new Error("parser did not provide a node end position");
  }
  return node.end;
}

function addEdit(edits: Edit[], node: any, replacement: string): void {
  addEditRange(edits, nodeStart(node), nodeEnd(node), replacement);
}

function addEditRange(
  edits: Edit[],
  start: number,
  end: number,
  replacement: string,
): void {
  if (
    edits.some(
      (edit) =>
        edit.start === start &&
        edit.end === end &&
        edit.replacement === replacement,
    )
  ) {
    return;
  }
  edits.push({ start, end, replacement });
}

function applyEdits(source: string, edits: readonly Edit[]): string {
  const ordered = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  const kept: Edit[] = [];
  for (const edit of ordered) {
    const previous = kept[kept.length - 1];
    if (previous !== undefined && edit.start < previous.end) {
      if (edit.start >= previous.start && edit.end <= previous.end) {
        continue;
      }
      throw new Error("overlapping ESLint flat config edits");
    }
    kept.push(edit);
  }
  let out = source;
  for (const edit of [...kept].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
  }
  return out;
}

function stringLiteralValue(node: any): string | null {
  if (
    (node?.type === "StringLiteral" || node?.type === "Literal") &&
    typeof node.value === "string"
  ) {
    return node.value;
  }
  return null;
}

function staticStringValue(node: any): string | null {
  const literal = stringLiteralValue(node);
  if (literal !== null) {
    return literal;
  }
  if (
    node?.type === "TemplateLiteral" &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1
  ) {
    const cooked = node.quasis[0]?.value?.cooked;
    return typeof cooked === "string" ? cooked : null;
  }
  return null;
}

function keyName(property: any, allowComputedString = false): string | null {
  if (property?.type !== "ObjectProperty" && property?.type !== "Property") {
    return null;
  }
  const key = property.key;
  if (property.computed === true) {
    return allowComputedString ? stringLiteralValue(key) : null;
  }
  if (key?.type === "Identifier" && typeof key.name === "string") {
    return key.name;
  }
  return stringLiteralValue(key);
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function eslintConfigReferencesJestPlugin(source: string): boolean {
  try {
    return moduleReferences(j(source) as core.Collection).length > 0;
  } catch {
    return source.includes(JEST_ESLINT_PLUGIN);
  }
}

function mappedVitestRule(jestRule: string): string | null {
  if (VITEST_RULE_NAME_SET.has(jestRule)) {
    return jestRule;
  }
  const renamed = (ESLINT_JEST_RULE_REGISTRY.renames as Record<string, string>)[
    jestRule
  ];
  return typeof renamed === "string" ? renamed : null;
}

function noEquivalentReason(jestRule: string): string {
  return (
    (ESLINT_JEST_RULE_REGISTRY.noEquivalent as Record<string, string>)[
      jestRule
    ] ?? "no @vitest/eslint-plugin equivalent"
  );
}

function moduleReferences(root: core.Collection): ModuleReference[] {
  const references: ModuleReference[] = [];
  root.find(j.ImportDeclaration).forEach((path: any) => {
    if (staticStringValue(path.node.source) === JEST_ESLINT_PLUGIN) {
      references.push({ kind: "import", path, node: path.node });
    }
  });
  root.find(j.ExportNamedDeclaration).forEach((path: any) => {
    if (staticStringValue(path.node.source) === JEST_ESLINT_PLUGIN) {
      references.push({ kind: "reexport", path, node: path.node });
    }
  });
  root.find(j.ExportAllDeclaration).forEach((path: any) => {
    if (staticStringValue(path.node.source) === JEST_ESLINT_PLUGIN) {
      references.push({ kind: "reexport", path, node: path.node });
    }
  });
  root.find(j.CallExpression).forEach((path: any) => {
    const first = path.node.arguments?.[0];
    if (staticStringValue(first) !== JEST_ESLINT_PLUGIN) {
      return;
    }
    if (
      path.node.callee?.type === "Identifier" &&
      path.node.callee.name === "require"
    ) {
      references.push({ kind: "require", path, node: path.node });
      return;
    }
    if (path.node.callee?.type === "Import") {
      references.push({ kind: "dynamic-import", path, node: path.node });
    }
  });
  return references;
}

function identifierPathForNode(root: core.Collection, node: any): any {
  let found: any = null;
  root.find(j.Identifier).forEach((path: any) => {
    if (path.node === node) {
      found = path;
    }
  });
  return found;
}

function supportedRequireBinding(
  file: string,
  reference: ModuleReference,
): Omit<BindingInfo, "scope"> {
  const callPath = reference.path;
  const declaratorPath = callPath.parent;
  if (
    declaratorPath?.node?.type !== "VariableDeclarator" ||
    callPath.name !== "init"
  ) {
    refuse(file, "unsupported eslint-plugin-jest require form");
  }
  const declarationPath = declaratorPath.parent;
  if (
    declarationPath?.node?.type !== "VariableDeclaration" ||
    declarationPath.node.kind !== "const" ||
    declarationPath.node.declarations?.length !== 1 ||
    declarationPath.parent?.node?.type !== "Program"
  ) {
    refuse(file, "unsupported eslint-plugin-jest require form");
  }
  const id = declaratorPath.node.id;
  if (
    id?.type !== "Identifier" ||
    typeof id.name !== "string" ||
    stringLiteralValue(reference.node.arguments[0]) !== JEST_ESLINT_PLUGIN
  ) {
    refuse(file, "unsupported eslint-plugin-jest require form");
  }
  return {
    name: id.name,
    localNode: id,
    moduleNode: reference.node.arguments[0],
  };
}

function bindingInfo(
  file: string,
  reference: ModuleReference,
  root: core.Collection,
): BindingInfo {
  let binding: Omit<BindingInfo, "scope">;
  if (reference.kind === "import") {
    const specifiers = reference.node.specifiers ?? [];
    if (
      reference.node.importKind === "type" ||
      specifiers.length !== 1 ||
      specifiers[0]?.type !== "ImportDefaultSpecifier" ||
      specifiers[0]?.local?.type !== "Identifier"
    ) {
      refuse(file, "unsupported eslint-plugin-jest import form");
    }
    binding = {
      name: specifiers[0].local.name,
      localNode: specifiers[0].local,
      moduleNode: reference.node.source,
    };
  } else if (reference.kind === "require") {
    binding = supportedRequireBinding(file, reference);
  } else {
    refuse(file, "unsupported use of eslint-plugin-jest");
  }

  const localPath = identifierPathForNode(root, binding.localNode);
  if (localPath === null) {
    throw new Error("could not find the eslint-plugin-jest binding");
  }
  const scope = localPath.scope?.lookup(binding.name) ?? localPath.scope;
  return { ...binding, scope };
}

function isPatternBindingIdentifier(path: any): boolean {
  let child = path;
  let parent = path.parent;
  for (;;) {
    if (parent === null || parent === undefined) {
      return false;
    }
    const type = parent.node?.type;
    if (type === "ObjectProperty" || type === "Property") {
      if (parent.node.computed === true && child.name === "key") {
        return false;
      }
      child = parent;
      parent = parent.parent;
      continue;
    }
    if (
      type === "ObjectPattern" ||
      type === "ArrayPattern" ||
      type === "RestElement" ||
      type === "AssignmentPattern" ||
      type === "TSParameterProperty"
    ) {
      child = parent;
      parent = parent.parent;
      continue;
    }
    if (type === "VariableDeclarator") {
      return child.name === "id";
    }
    if (
      type === "FunctionDeclaration" ||
      type === "FunctionExpression" ||
      type === "ArrowFunctionExpression" ||
      type === "ObjectMethod" ||
      type === "ClassMethod" ||
      type === "ClassPrivateMethod" ||
      type === "TSDeclareFunction"
    ) {
      return child.name === "id" || typeof child.name === "number";
    }
    if (type === "CatchClause") {
      return child.name === "param";
    }
    if (type === "ClassDeclaration" || type === "ClassExpression") {
      return child.name === "id";
    }
    if (
      type === "TSTypeAliasDeclaration" ||
      type === "TSInterfaceDeclaration" ||
      type === "TSEnumDeclaration"
    ) {
      return child.name === "id";
    }
    if (type === "TSTypeParameter") {
      return child.name === "name";
    }
    return false;
  }
}

function isBindingIdentifier(path: any): boolean {
  const parentType = path.parent?.node?.type;
  if (
    (parentType === "ImportDefaultSpecifier" ||
      parentType === "ImportNamespaceSpecifier" ||
      parentType === "ImportSpecifier") &&
    path.name === "local"
  ) {
    return true;
  }
  return isPatternBindingIdentifier(path);
}

function hasVitestBinding(root: core.Collection): boolean {
  let found = false;
  root.find(j.Identifier, { name: "vitest" }).forEach((path: any) => {
    if (isBindingIdentifier(path)) {
      found = true;
    }
  });
  return found;
}

function isNonReferenceKey(path: any): boolean {
  const parent = path.parent;
  const type = parent?.node?.type;
  if (
    (type === "ObjectProperty" || type === "Property") &&
    path.name === "key" &&
    parent.node.computed !== true
  ) {
    return true;
  }
  if (
    (type === "MemberExpression" || type === "OptionalMemberExpression") &&
    path.name === "property" &&
    parent.node.computed !== true
  ) {
    return true;
  }
  if (
    (type === "ObjectMethod" ||
      type === "ClassMethod" ||
      type === "ClassPrivateMethod" ||
      type === "ObjectTypeProperty") &&
    path.name === "key" &&
    parent.node.computed !== true
  ) {
    return true;
  }
  return false;
}

function presetConfigUse(path: any): { node: any; preset: string } | null {
  const innerPath = path.parent;
  if (
    innerPath?.node?.type !== "MemberExpression" ||
    path.name !== "object" ||
    innerPath.node.computed === true ||
    innerPath.node.property?.type !== "Identifier" ||
    innerPath.node.property.name !== "configs"
  ) {
    return null;
  }
  const outerPath = innerPath.parent;
  if (
    outerPath?.node?.type !== "MemberExpression" ||
    innerPath.name !== "object" ||
    outerPath.node.computed !== true
  ) {
    return null;
  }
  const preset = stringLiteralValue(outerPath.node.property);
  if (preset === null || !PRESET_NAMES.has(preset)) {
    return null;
  }
  return { node: outerPath.node, preset };
}

function isInSpread(path: any): boolean {
  let current = path;
  let parent = current.parent;
  while (
    parent !== null &&
    parent !== undefined &&
    [
      "ParenthesizedExpression",
      "TSAsExpression",
      "TSSatisfiesExpression",
      "TSTypeAssertion",
      "ChainExpression",
    ].includes(parent.node?.type) &&
    current.name === "expression"
  ) {
    current = parent;
    parent = parent.parent;
  }
  return parent?.node?.type === "SpreadElement" && current.name === "argument";
}

function pluginValueUse(path: any): any {
  const propertyPath = path.parent;
  if (
    propertyPath?.node?.type !== "ObjectProperty" ||
    path.name !== "value" ||
    propertyPath.node.computed === true ||
    keyName(propertyPath.node) !== "jest"
  ) {
    return null;
  }
  const objectPath = propertyPath.parent;
  if (objectPath?.node?.type !== "ObjectExpression") {
    return null;
  }
  const pluginsPropertyPath = objectPath.parent;
  if (
    pluginsPropertyPath?.node?.type !== "ObjectProperty" ||
    objectPath.name !== "value" ||
    pluginsPropertyPath.node.computed === true ||
    keyName(pluginsPropertyPath.node) !== "plugins"
  ) {
    return null;
  }
  return propertyPath.node;
}

function quoteFor(source: string, node: any): string {
  return source.charAt(nodeStart(node)) === '"' ? '"' : "'";
}

function booleanLiteralTrue(node: any): boolean {
  return (
    (node?.type === "BooleanLiteral" || node?.type === "Literal") &&
    node.value === true
  );
}

function hasProjectServiceEnabled(root: core.Collection): boolean {
  let found = false;
  root.find(j.ObjectExpression).forEach((path: any) => {
    for (const property of path.node.properties ?? []) {
      if (
        keyName(property) === "projectService" &&
        booleanLiteralTrue(property.value)
      ) {
        found = true;
      }
    }
  });
  return found;
}

function vitestConfigIgnoreTarget(
  root: core.Collection,
): VitestConfigIgnoreTarget | null {
  if (!hasProjectServiceEnabled(root)) return null;
  let target: VitestConfigIgnoreTarget | null = null;
  root.find(j.ObjectExpression).forEach((path: any) => {
    if (target !== null) return;
    const properties = Array.isArray(path.node.properties)
      ? path.node.properties
      : [];
    if (properties.length !== 1) return;
    const property = properties[0];
    if (keyName(property) !== "ignores") return;
    const value = property.value;
    if (value?.type !== "ArrayExpression") return;
    const elements = Array.isArray(value.elements) ? value.elements : [];
    const values: string[] = [];
    for (const element of elements) {
      const entry = stringLiteralValue(element);
      if (entry === null) return;
      values.push(entry);
    }
    if (
      values.some((entry) =>
        ["vitest.config.mjs", "*.mjs", "**/*.mjs"].includes(entry),
      )
    ) {
      return;
    }
    target = { propertyNode: property, arrayNode: value };
  });
  return target;
}

function lineStartIn(source: string, index: number): number {
  let pos = index - 1;
  while (pos >= 0 && source[pos] !== "\n") pos -= 1;
  return pos + 1;
}

function indentationBeforeIn(source: string, index: number): string {
  const start = lineStartIn(source, index);
  return /^[ \t]*/u.exec(source.slice(start, index))?.[0] ?? "";
}

function inferIndentUnitIn(source: string): string {
  for (const line of source.split(/\r?\n/u)) {
    const indent = /^([ \t]+)\S/u.exec(line)?.[1];
    if (indent !== undefined) return indent;
  }
  return "  ";
}

function newlineIn(source: string): string {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

function skipJsTrivia(source: string, start: number, end: number): number {
  let pos = start;
  for (;;) {
    while (pos < end && /\s/u.test(source[pos] ?? "")) pos += 1;
    if (source[pos] === "/" && source[pos + 1] === "/") {
      pos += 2;
      while (pos < end && source[pos] !== "\n") pos += 1;
      continue;
    }
    if (source[pos] === "/" && source[pos + 1] === "*") {
      const close = source.indexOf("*/", pos + 2);
      if (close === -1 || close + 2 > end) return end;
      pos = close + 2;
      continue;
    }
    return pos;
  }
}

function trailingArrayComma(
  source: string,
  start: number,
  end: number,
): number | null {
  let pos = start;
  let comma: number | null = null;
  while (pos < end) {
    pos = skipJsTrivia(source, pos, end);
    if (pos >= end) break;
    if (source[pos] !== ",") return null;
    comma = pos;
    pos += 1;
  }
  return comma;
}

function vitestIgnoreQuote(source: string, arrayNode: any): string {
  const elements = Array.isArray(arrayNode.elements) ? arrayNode.elements : [];
  for (let index = elements.length - 1; index >= 0; index -= 1) {
    const element = elements[index];
    if (element != null) return quoteFor(source, element);
  }
  return "'";
}

function vitestIgnoreInsertionEdits(
  source: string,
  target: VitestConfigIgnoreTarget,
): Edit[] {
  const arrayNode = target.arrayNode;
  const elements = Array.isArray(arrayNode.elements) ? arrayNode.elements : [];
  const closeIndex = nodeEnd(arrayNode) - 1;
  const quote = vitestIgnoreQuote(source, arrayNode);
  const elementText = `${quote}vitest.config.mjs${quote}`;
  const closeLineStart = lineStartIn(source, closeIndex);
  const closingOnOwnLine = /^[ \t]*$/u.test(
    source.slice(closeLineStart, closeIndex),
  );
  const last = elements[elements.length - 1];

  if (closingOnOwnLine) {
    const edits: Edit[] = [];
    let elementIndent: string;
    if (last != null) {
      const lastLineStart = lineStartIn(source, nodeStart(last));
      const lastPrefix = source.slice(lastLineStart, nodeStart(last));
      elementIndent = /^[ \t]*$/u.test(lastPrefix)
        ? lastPrefix
        : indentationBeforeIn(source, closeIndex) + inferIndentUnitIn(source);
    } else {
      elementIndent =
        indentationBeforeIn(source, closeIndex) + inferIndentUnitIn(source);
    }
    const trailingComma =
      last == null
        ? null
        : trailingArrayComma(source, nodeEnd(last), closeIndex);
    if (last != null && trailingComma === null) {
      edits.push({
        start: nodeEnd(last),
        end: nodeEnd(last),
        replacement: ",",
      });
    }
    edits.push({
      start: closeLineStart,
      end: closeLineStart,
      replacement: `${elementIndent}${elementText}${trailingComma === null ? "" : ","}${newlineIn(source)}`,
    });
    return edits;
  }

  if (last == null) {
    const interior = source.slice(nodeStart(arrayNode) + 1, closeIndex);
    if (!interior.includes("/")) {
      return [
        {
          start: nodeStart(arrayNode) + 1,
          end: closeIndex,
          replacement: elementText,
        },
      ];
    }
    return [
      {
        start: nodeStart(arrayNode) + 1,
        end: nodeStart(arrayNode) + 1,
        replacement: `${elementText} `,
      },
    ];
  }

  const trailingComma = trailingArrayComma(source, nodeEnd(last), closeIndex);
  if (trailingComma !== null) {
    return [
      {
        start: trailingComma + 1,
        end: trailingComma + 1,
        replacement: ` ${elementText},`,
      },
    ];
  }
  return [
    {
      start: nodeEnd(last),
      end: nodeEnd(last),
      replacement: `, ${elementText}`,
    },
  ];
}

export function eslintConfigNeedsVitestConfigIgnore(source: string): boolean {
  try {
    return vitestConfigIgnoreTarget(j(source) as core.Collection) !== null;
  } catch {
    return false;
  }
}

export function addVitestConfigIgnoreToEslintFlatConfig(
  source: string,
): string | null {
  let root: core.Collection;
  try {
    root = j(source) as core.Collection;
  } catch {
    return null;
  }
  const target = vitestConfigIgnoreTarget(root);
  if (target === null) return null;
  return applyEdits(source, vitestIgnoreInsertionEdits(source, target));
}

function replaceModuleSpecifier(
  edits: Edit[],
  source: string,
  moduleNode: any,
): void {
  const quote = quoteFor(source, moduleNode);
  addEdit(edits, moduleNode, `${quote}@vitest/eslint-plugin${quote}`);
}

function jsonRuleValue(file: string, rule: string, value: unknown): string {
  try {
    const serialized: unknown = JSON.stringify(value);
    if (typeof serialized !== "string") {
      refuse(file, `preset rule jest/${rule} has a non-JSON value`);
    }
    return serialized;
  } catch (error) {
    if (error instanceof Refusal) {
      throw error;
    }
    refuse(file, `preset rule jest/${rule} has a non-JSON value`);
  }
}

function presetObjectLiteral(
  file: string,
  input: EslintJestMigrationInput,
  preset: string,
  carried: Set<string>,
  dropped: Map<string, string>,
): string {
  const rules: unknown = input.jestPresets[preset];
  if (typeof rules !== "object" || rules === null) {
    refuse(file, `eslint-plugin-jest preset ${preset} was not provided`);
  }
  const entries: string[] = [];
  for (const [ruleKey, value] of Object.entries(rules)) {
    const jestRule = ruleKey.startsWith("jest/")
      ? ruleKey.slice("jest/".length)
      : ruleKey;
    const mapped = mappedVitestRule(jestRule);
    if (mapped === null) {
      dropped.set(jestRule, noEquivalentReason(jestRule));
      continue;
    }
    carried.add(`vitest/${mapped}`);
    entries.push(`'vitest/${mapped}': ${jsonRuleValue(file, jestRule, value)}`);
  }
  const rulesText = entries.length === 0 ? "{}" : `{ ${entries.join(", ")} }`;
  return `{ plugins: { vitest }, languageOptions: { globals: vitest.configs.env.languageOptions.globals }, rules: ${rulesText} }`;
}

function leadingCommentStart(
  property: any,
  after: number,
  before: number,
): number {
  let earliest = before;
  const comments = property?.leadingComments ?? property?.comments ?? [];
  if (Array.isArray(comments)) {
    for (const comment of comments) {
      if (
        typeof comment?.start === "number" &&
        comment.start >= after &&
        comment.start < earliest
      ) {
        earliest = comment.start;
      }
    }
  }
  return earliest;
}

function propertyRemovalEdit(objectNode: any, propertyNode: any): Edit {
  const properties: any[] = Array.isArray(objectNode.properties)
    ? objectNode.properties
    : [];
  const index = properties.findIndex(
    (property: any) => property === propertyNode,
  );
  if (index === -1) {
    return {
      start: nodeStart(propertyNode),
      end: nodeEnd(propertyNode),
      replacement: "",
    };
  }
  if (index < properties.length - 1) {
    const next = properties[index + 1];
    const end = leadingCommentStart(
      next,
      nodeEnd(propertyNode),
      nodeStart(next),
    );
    return { start: nodeStart(propertyNode), end, replacement: "" };
  }
  if (index > 0) {
    const previous = properties[index - 1];
    return {
      start: nodeEnd(previous),
      end: nodeEnd(propertyNode),
      replacement: "",
    };
  }
  return {
    start: nodeStart(propertyNode),
    end: nodeEnd(propertyNode),
    replacement: "",
  };
}

function firstNonVersionSettingsKey(settingsJestObject: any): string | null {
  const properties = Array.isArray(settingsJestObject.properties)
    ? settingsJestObject.properties
    : [];
  for (const property of properties) {
    if (property?.type !== "ObjectProperty" && property?.type !== "Property") {
      return null;
    }
    const name = keyName(property, true);
    if (name === "version") {
      continue;
    }
    return name;
  }
  return null;
}

function settingsJestIsVersionOnly(value: any): boolean {
  if (value?.type !== "ObjectExpression") {
    return false;
  }
  const properties = Array.isArray(value.properties) ? value.properties : [];
  if (properties.length !== 1) {
    return false;
  }
  const only = properties[0];
  return keyName(only, true) === "version";
}

function collectSettingsEdits(
  file: string,
  root: core.Collection,
  edits: Edit[],
): void {
  root.find(j.ObjectProperty).forEach((settingsPath: any) => {
    if (keyName(settingsPath.node, true) !== "settings") {
      return;
    }
    const settingsObject = settingsPath.node.value;
    if (settingsObject?.type !== "ObjectExpression") {
      return;
    }
    const settingsProperties = Array.isArray(settingsObject.properties)
      ? settingsObject.properties
      : [];
    const jestProperties = settingsProperties.filter(
      (property: any) => keyName(property, true) === "jest",
    );
    if (jestProperties.length === 0) {
      return;
    }
    for (const jestProperty of jestProperties) {
      const value = jestProperty.value;
      if (!settingsJestIsVersionOnly(value)) {
        const key =
          value?.type === "ObjectExpression"
            ? firstNonVersionSettingsKey(value)
            : null;
        refuse(
          file,
          key === null
            ? "settings.jest has no Vitest equivalent"
            : `settings.jest.${key} has no Vitest equivalent`,
        );
      }
    }
    if (jestProperties.length === settingsProperties.length) {
      const parentObject = settingsPath.parent?.node;
      if (parentObject?.type !== "ObjectExpression") {
        refuse(file, "settings.jest is not inside an object literal");
      }
      const removal = propertyRemovalEdit(parentObject, settingsPath.node);
      addEditRange(edits, removal.start, removal.end, removal.replacement);
      return;
    }
    for (const jestProperty of jestProperties) {
      const removal = propertyRemovalEdit(settingsObject, jestProperty);
      addEditRange(edits, removal.start, removal.end, removal.replacement);
    }
  });
}

function collectRuleKeyEdits(
  file: string,
  source: string,
  root: core.Collection,
  edits: Edit[],
  carried: Set<string>,
): void {
  root.find(j.ObjectProperty).forEach((path: any) => {
    if (path.parent?.node?.type !== "ObjectExpression") {
      return;
    }
    const key = path.node.key;
    if (key?.type === "TemplateLiteral") {
      const head = key.quasis?.[0]?.value?.cooked;
      if (typeof head === "string" && head.startsWith("jest/")) {
        refuse(file, `template rule key ${head} is not supported`);
      }
      return;
    }
    const ruleKey = stringLiteralValue(key);
    if (ruleKey === null) {
      return;
    }
    if (ruleKey.startsWith("vitest/")) {
      carried.add(ruleKey);
      return;
    }
    if (!ruleKey.startsWith("jest/")) {
      return;
    }
    const jestRule = ruleKey.slice("jest/".length);
    const mapped = mappedVitestRule(jestRule);
    if (mapped === null) {
      refuse(file, `jest/${jestRule} has no @vitest/eslint-plugin equivalent`);
    }
    const quote = quoteFor(source, key);
    addEdit(edits, key, `${quote}vitest/${mapped}${quote}`);
    carried.add(`vitest/${mapped}`);
  });
}

function collectBindingAndUseEdits(
  file: string,
  input: EslintJestMigrationInput,
  root: core.Collection,
  binding: BindingInfo,
  edits: Edit[],
  carried: Set<string>,
  dropped: Map<string, string>,
): void {
  addEdit(edits, binding.localNode, "vitest");
  replaceModuleSpecifier(edits, input.source, binding.moduleNode);

  root.find(j.Identifier, { name: binding.name }).forEach((path: any) => {
    if (path.scope?.lookup(binding.name) !== binding.scope) {
      return;
    }
    if (path.node === binding.localNode) {
      return;
    }
    if (isNonReferenceKey(path)) {
      return;
    }

    const presetUse = presetConfigUse(path);
    if (presetUse !== null) {
      if (isInSpread(path.parent?.parent)) {
        refuse(file, "unsupported use of eslint-plugin-jest");
      }
      addEdit(
        edits,
        presetUse.node,
        presetObjectLiteral(file, input, presetUse.preset, carried, dropped),
      );
      return;
    }

    const pluginProperty = pluginValueUse(path);
    if (pluginProperty !== null) {
      if (pluginProperty.shorthand === true) {
        addEdit(edits, pluginProperty, "vitest");
      } else {
        addEdit(edits, pluginProperty.key, "vitest");
        addEdit(edits, pluginProperty.value, "vitest");
      }
      return;
    }

    refuse(file, "unsupported use of eslint-plugin-jest");
  });
}

export function migrateEslintJestFlatConfig(
  input: EslintJestMigrationInput,
): EslintJestMigrationResult | null {
  let root: core.Collection;
  try {
    root = j(input.source) as core.Collection;
  } catch (error) {
    refuse(
      input.file,
      `cannot parse ESLint flat config: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const references = moduleReferences(root);
  if (references.length === 0) {
    return null;
  }
  if (references.length > 1) {
    refuse(input.file, "multiple imports of eslint-plugin-jest");
  }
  const reference = references[0]!;
  const binding = bindingInfo(input.file, reference, root);
  if (hasVitestBinding(root)) {
    refuse(input.file, "an identifier named vitest is already bound");
  }

  const edits: Edit[] = [];
  const carried = new Set<string>();
  const dropped = new Map<string, string>();
  collectBindingAndUseEdits(
    input.file,
    input,
    root,
    binding,
    edits,
    carried,
    dropped,
  );
  collectRuleKeyEdits(input.file, input.source, root, edits, carried);
  collectSettingsEdits(input.file, root, edits);

  return {
    source: applyEdits(input.source, edits),
    carried: [...carried].sort(compareAscii),
    dropped: [...dropped.entries()]
      .map(([rule, reason]) => ({ rule, reason }))
      .sort((a, b) => compareAscii(a.rule, b.rule)),
  };
}
