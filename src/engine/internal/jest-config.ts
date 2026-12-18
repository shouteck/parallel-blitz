import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import jscodeshift from "jscodeshift";
import type * as core from "jscodeshift";
import { Refusal } from "../../contracts/index.js";
import type { CollectCoverageWhen } from "./coverage-settings.js";
import { pathExists, readTextIfExists, toPosixPath } from "./fs-utils.js";
import {
  type JestConfigGap,
  splitUntranslatableJestConfig,
} from "./jest-config-gaps.js";
import { resolveCatalogRange } from "./package-catalog.js";

export type { CollectCoverageWhen } from "./coverage-settings.js";

const j = jscodeshift.withParser("tsx");

export interface JestConfigInfo {
  readonly source: "package" | "file" | "default";
  readonly configPath: string | null;
  readonly environment: string;
  readonly setupFiles: readonly string[];
  readonly setupFilesAfterEnv: readonly string[];
  readonly testMatch: readonly string[];
  readonly testRegex: readonly string[];
  readonly testPathIgnorePatterns: readonly string[];
  readonly modulePathIgnorePatterns: readonly string[];
  readonly roots: readonly string[];
  readonly moduleFileExtensions: readonly string[];
  readonly moduleDirectories: readonly string[];
  readonly modulePaths: readonly string[];
  readonly jestVersion: string | null;
  readonly moduleNameMapper: Readonly<Record<string, unknown>>;
  readonly rootDir: string;
  readonly usesGlobals: boolean;
  readonly collectCoverageWhen: CollectCoverageWhen | null;
  readonly computedAtRuntime?: boolean;
  /** The translatable part of the config; untranslatable parts are in gaps. */
  readonly raw: Readonly<Record<string, unknown>>;
  /** Parts of the config left out because they have no exact Vitest translation. */
  readonly gaps: readonly JestConfigGap[];
}

interface AstNodeLike {
  readonly type: string;
  readonly [key: string]: unknown;
}

function asNode(value: unknown): AstNodeLike | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  return typeof candidate.type === "string" ? (candidate as AstNodeLike) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function nodeProperty(node: AstNodeLike, key: string): unknown {
  return node[key];
}

function unwrapExpression(node: AstNodeLike): AstNodeLike {
  let current = node;
  for (;;) {
    if (
      current.type === "TSAsExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "ParenthesizedExpression"
    ) {
      const next = asNode(nodeProperty(current, "expression"));
      if (next === null) {
        return current;
      }
      current = next;
      continue;
    }
    return current;
  }
}

function keyName(key: unknown): string | null {
  const keyNode = asNode(key);
  if (keyNode === null) {
    return null;
  }
  if (keyNode.type === "Identifier") {
    const value = nodeProperty(keyNode, "name");
    return typeof value === "string" ? value : null;
  }
  if (keyNode.type === "StringLiteral" || keyNode.type === "Literal") {
    const value = nodeProperty(keyNode, "value");
    return typeof value === "string" ? value : null;
  }
  return null;
}

type StaticValue =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false };

interface StaticValueOptions {
  readonly rootDirDirnameIsDefault: boolean;
}

const TS_JEST_PRESET_HELPER_NAMES = new Set([
  "createDefaultPreset",
  "createDefaultEsmPreset",
  "createJsWithTsPreset",
  "createJsWithTsEsmPreset",
  "createJsWithBabelPreset",
  "createJsWithBabelEsmPreset",
]);

const TS_JEST_PRESET_OPTION_NAMES = new Set([
  "tsconfig",
  "isolatedModules",
  "diagnostics",
  "useESM",
]);

interface TsJestPresetHelperUse {
  readonly helper: string;
  readonly options: Record<string, unknown>;
}

interface TsJestPresetContext {
  readonly imports: ReadonlyMap<string, string>;
  readonly bindings: ReadonlyMap<string, TsJestPresetHelperUse>;
}

interface AstPathLike {
  readonly node: unknown;
  readonly parent?: AstPathLike | null;
}

function staticFailure(): StaticValue {
  return { ok: false };
}

function staticValue(
  node: AstNodeLike,
  options?: StaticValueOptions,
): StaticValue {
  const unwrapped = unwrapExpression(node);
  const value = nodeProperty(unwrapped, "value");

  if (
    unwrapped.type === "StringLiteral" ||
    unwrapped.type === "NumericLiteral" ||
    unwrapped.type === "BooleanLiteral" ||
    unwrapped.type === "NullLiteral" ||
    unwrapped.type === "Literal"
  ) {
    return { ok: true, value: value ?? null };
  }

  if (unwrapped.type === "TemplateLiteral") {
    if (asArray(nodeProperty(unwrapped, "expressions")).length > 0) {
      return staticFailure();
    }
    const quasis = asArray(nodeProperty(unwrapped, "quasis"));
    if (quasis.length !== 1) {
      return staticFailure();
    }
    const quasi = asNode(quasis[0]);
    const cooked =
      quasi === null ? undefined : asNode(nodeProperty(quasi, "value"))?.cooked;
    return typeof cooked === "string"
      ? { ok: true, value: cooked }
      : staticFailure();
  }

  if (unwrapped.type === "UnaryExpression") {
    const operator = nodeProperty(unwrapped, "operator");
    const argument = asNode(nodeProperty(unwrapped, "argument"));
    if (argument !== null) {
      const inner = staticValue(argument);
      if (inner.ok && typeof inner.value === "number") {
        if (operator === "-") return { ok: true, value: -inner.value };
        if (operator === "+") return { ok: true, value: inner.value };
      }
    }
    return staticFailure();
  }

  if (unwrapped.type === "ArrayExpression") {
    const elements: unknown[] = [];
    for (const elementValue of asArray(nodeProperty(unwrapped, "elements"))) {
      const element = asNode(elementValue);
      if (element === null) {
        return staticFailure();
      }
      const item = staticValue(element);
      if (!item.ok) {
        return staticFailure();
      }
      elements.push(item.value);
    }
    return { ok: true, value: elements };
  }

  if (unwrapped.type === "ObjectExpression") {
    const output: Record<string, unknown> = {};
    for (const propertyValue of asArray(
      nodeProperty(unwrapped, "properties"),
    )) {
      const property = asNode(propertyValue);
      if (
        property === null ||
        (property.type !== "ObjectProperty" && property.type !== "Property") ||
        nodeProperty(property, "computed") === true
      ) {
        return staticFailure();
      }
      const name = keyName(nodeProperty(property, "key"));
      const propertyValueNode = asNode(nodeProperty(property, "value"));
      if (name === null || propertyValueNode === null) {
        return staticFailure();
      }
      if (
        options?.rootDirDirnameIsDefault === true &&
        name === "rootDir" &&
        propertyValueNode.type === "Identifier" &&
        nodeProperty(propertyValueNode, "name") === "__dirname"
      ) {
        delete output.rootDir;
        continue;
      }
      const item = staticValue(propertyValueNode);
      if (!item.ok) {
        return staticFailure();
      }
      output[name] = item.value;
    }
    return { ok: true, value: output };
  }

  return staticFailure();
}

function stringLiteralValue(node: AstNodeLike | null): string | null {
  if (node === null) return null;
  const unwrapped = unwrapExpression(node);
  if (unwrapped.type !== "StringLiteral" && unwrapped.type !== "Literal") {
    return null;
  }
  const value = nodeProperty(unwrapped, "value");
  return typeof value === "string" ? value : null;
}

function memberPart(
  node: AstNodeLike | null,
  name: string,
  allowComputed: boolean,
): boolean {
  if (node === null || node.type !== "MemberExpression") return false;
  const property = asNode(nodeProperty(node, "property"));
  const computed = nodeProperty(node, "computed") === true;
  if (!computed) {
    return (
      property?.type === "Identifier" && nodeProperty(property, "name") === name
    );
  }
  return allowComputed && stringLiteralValue(property) === name;
}

function isProcessEnvCi(node: AstNodeLike | null): boolean {
  if (node === null) return false;
  const unwrapped = unwrapExpression(node);
  if (unwrapped.type !== "MemberExpression") return false;
  if (!memberPart(unwrapped, "CI", true)) return false;
  const object = asNode(nodeProperty(unwrapped, "object"));
  if (object === null || object.type !== "MemberExpression") return false;
  if (!memberPart(object, "env", false)) return false;
  const processNode = asNode(nodeProperty(object, "object"));
  return (
    processNode?.type === "Identifier" &&
    nodeProperty(processNode, "name") === "process"
  );
}

interface CiExpressionShape {
  readonly expression: string;
  readonly comparison: boolean;
}

function ciExpressionShape(node: AstNodeLike | null): CiExpressionShape | null {
  if (node === null) return null;
  const unwrapped = unwrapExpression(node);
  if (isProcessEnvCi(unwrapped)) {
    return { expression: "process.env.CI", comparison: false };
  }
  if (
    unwrapped.type === "BinaryExpression" &&
    ["===", "!=="].includes(String(nodeProperty(unwrapped, "operator")))
  ) {
    const left = asNode(nodeProperty(unwrapped, "left"));
    const right = asNode(nodeProperty(unwrapped, "right"));
    const value = stringLiteralValue(right);
    if (isProcessEnvCi(left) && value !== null) {
      return {
        expression: `process.env.CI ${String(nodeProperty(unwrapped, "operator"))} ${JSON.stringify(value)}`,
        comparison: true,
      };
    }
  }
  if (
    unwrapped.type === "UnaryExpression" &&
    nodeProperty(unwrapped, "operator") === "!"
  ) {
    const argument = asNode(nodeProperty(unwrapped, "argument"));
    if (isProcessEnvCi(argument)) {
      return { expression: "!process.env.CI", comparison: false };
    }
    const inner =
      argument === null
        ? null
        : asNode(nodeProperty(unwrapExpression(argument), "argument"));
    if (
      argument !== null &&
      unwrapExpression(argument).type === "UnaryExpression" &&
      nodeProperty(unwrapExpression(argument), "operator") === "!" &&
      isProcessEnvCi(inner)
    ) {
      return { expression: "!!process.env.CI", comparison: false };
    }
  }
  return null;
}

function directCoverageExpression(node: AstNodeLike): string | null {
  const unwrapped = unwrapExpression(node);
  const direct = ciExpressionShape(unwrapped);
  if (direct !== null) return direct.expression;
  if (
    unwrapped.type !== "UnaryExpression" ||
    nodeProperty(unwrapped, "operator") !== "!"
  ) {
    return null;
  }
  const inner = ciExpressionShape(asNode(nodeProperty(unwrapped, "argument")));
  if (inner === null) return null;
  return inner.comparison ? `!(${inner.expression})` : `!${inner.expression}`;
}

interface IdentifierPathLike {
  readonly node: unknown;
  readonly parent?: { readonly node: AstNodeLike };
}

function identifierReferenceLike(path: IdentifierPathLike): boolean {
  const parent = path.parent?.node;
  if (parent === undefined) return true;
  if (
    ["MemberExpression", "OptionalMemberExpression"].includes(parent.type) &&
    nodeProperty(parent, "property") === path.node &&
    nodeProperty(parent, "computed") !== true
  ) {
    return false;
  }
  if (
    ["Property", "ObjectProperty"].includes(parent.type) &&
    nodeProperty(parent, "key") === path.node &&
    nodeProperty(parent, "computed") !== true &&
    nodeProperty(parent, "shorthand") !== true
  ) {
    return false;
  }
  return true;
}

interface CoverageDeclarator {
  readonly id: AstNodeLike;
  readonly init: AstNodeLike;
  readonly kind: unknown;
}

function computedCollectCoverage(
  node: AstNodeLike,
  declarators: ReadonlyMap<string, CoverageDeclarator>,
  collection: core.Collection<unknown>,
): CollectCoverageWhen | null {
  const direct = directCoverageExpression(node);
  if (direct !== null) {
    return { declaration: null, expression: direct };
  }
  const unwrapped = unwrapExpression(node);
  let valueNode = unwrapped;
  let negated = false;
  if (
    unwrapped.type === "UnaryExpression" &&
    nodeProperty(unwrapped, "operator") === "!"
  ) {
    const argument = asNode(nodeProperty(unwrapped, "argument"));
    if (argument === null) return null;
    valueNode = unwrapExpression(argument);
    negated = true;
  }
  if (valueNode.type !== "Identifier") return null;
  const name = nodeProperty(valueNode, "name");
  if (typeof name !== "string") return null;
  const declarator = declarators.get(name);
  if (declarator === undefined || declarator.kind !== "const") return null;
  const initializer = ciExpressionShape(declarator.init);
  if (initializer === null) return null;
  let extraReferences = 0;
  collection.find(j.Identifier, { name }).forEach((path) => {
    if (
      Object.is(path.node, declarator.id) ||
      Object.is(path.node, valueNode)
    ) {
      return;
    }
    if (identifierReferenceLike(path)) {
      extraReferences += 1;
    }
  });
  if (extraReferences > 0) return null;
  return {
    declaration: `const ${name} = ${initializer.expression};`,
    expression: `${negated ? "!" : ""}${name}`,
  };
}

interface ExtractedJestObject {
  readonly raw: Record<string, unknown>;
  readonly collectCoverageWhen: CollectCoverageWhen | null;
}

function staticTopLevelObject(
  candidate: AstNodeLike,
  options: StaticValueOptions | undefined,
  declarators: ReadonlyMap<string, CoverageDeclarator>,
  collection: core.Collection<unknown>,
  tsJestPresets: TsJestPresetContext | undefined,
  fileName: string,
): ExtractedJestObject | null {
  const parsed = staticValue(candidate, options);
  if (
    parsed.ok &&
    typeof parsed.value === "object" &&
    parsed.value !== null &&
    !Array.isArray(parsed.value)
  ) {
    return {
      raw: parsed.value as Record<string, unknown>,
      collectCoverageWhen: null,
    };
  }
  if (candidate.type !== "ObjectExpression") return null;
  const output: Record<string, unknown> = {};
  let collectCoverageWhen: CollectCoverageWhen | null = null;
  for (const propertyValue of asArray(nodeProperty(candidate, "properties"))) {
    const property = asNode(propertyValue);
    if (property?.type === "SpreadElement") {
      if (tsJestPresets === undefined) return null;
      const argument = asNode(nodeProperty(property, "argument"));
      if (argument === null) return null;
      let use: TsJestPresetHelperUse | null = null;
      const unwrappedArgument = unwrapExpression(argument);
      if (unwrappedArgument.type === "Identifier") {
        const bindingName = nodeProperty(unwrappedArgument, "name");
        use =
          typeof bindingName === "string"
            ? (tsJestPresets.bindings.get(bindingName) ?? null)
            : null;
      } else {
        use = parseTsJestPresetHelperCall(
          unwrappedArgument,
          tsJestPresets.imports,
          fileName,
        );
      }
      if (use === null) return null;
      Object.assign(output, tsJestPresetObject(use));
      continue;
    }
    if (
      property === null ||
      (property.type !== "ObjectProperty" && property.type !== "Property") ||
      nodeProperty(property, "computed") === true
    ) {
      return null;
    }
    const name = keyName(nodeProperty(property, "key"));
    const propertyValueNode = asNode(nodeProperty(property, "value"));
    if (name === null || propertyValueNode === null) return null;
    if (
      options?.rootDirDirnameIsDefault === true &&
      name === "rootDir" &&
      propertyValueNode.type === "Identifier" &&
      nodeProperty(propertyValueNode, "name") === "__dirname"
    ) {
      delete output.rootDir;
      continue;
    }
    const item = staticValue(propertyValueNode);
    if (item.ok) {
      output[name] = item.value;
      continue;
    }
    if (name !== "collectCoverage") return null;
    const computed = computedCollectCoverage(
      propertyValueNode,
      declarators,
      collection,
    );
    if (computed === null) return null;
    collectCoverageWhen = computed;
  }
  return { raw: output, collectCoverageWhen };
}

function runtimeImportRefusal(fileName: string): never {
  throw new Refusal(
    "unsupported-config",
    `Jest config ${fileName} uses runtime imports that cannot be read statically`,
  );
}

function validateImportDeclarations(
  body: readonly unknown[],
  fileName: string,
): Map<string, string> {
  const tsJestHelpers = new Map<string, string>();
  for (const statementValue of body) {
    const statement = asNode(statementValue);
    if (statement?.type !== "ImportDeclaration") {
      continue;
    }
    if (nodeProperty(statement, "importKind") === "type") {
      continue;
    }
    const source = stringLiteralValue(
      asNode(nodeProperty(statement, "source")),
    );
    const specifiers = asArray(nodeProperty(statement, "specifiers"));
    const runtimeSpecifiers = specifiers.filter((specifierValue) => {
      const specifier = asNode(specifierValue);
      return (
        specifier !== null && nodeProperty(specifier, "importKind") !== "type"
      );
    });
    const importsRuntimeValue =
      specifiers.length === 0 || runtimeSpecifiers.length > 0;
    if (!importsRuntimeValue) {
      continue;
    }
    const allowedTsJestHelpers =
      source === "ts-jest" &&
      specifiers.length > 0 &&
      runtimeSpecifiers.every((specifierValue) => {
        const specifier = asNode(specifierValue);
        if (specifier?.type !== "ImportSpecifier") {
          return false;
        }
        const imported = keyName(nodeProperty(specifier, "imported"));
        return imported !== null && TS_JEST_PRESET_HELPER_NAMES.has(imported);
      });
    if (!allowedTsJestHelpers) {
      runtimeImportRefusal(fileName);
    }
    for (const specifierValue of runtimeSpecifiers) {
      const specifier = asNode(specifierValue);
      const imported = keyName(
        specifier === null ? null : nodeProperty(specifier, "imported"),
      );
      const local = asNode(
        specifier === null ? null : nodeProperty(specifier, "local"),
      );
      const localName =
        local === null ? undefined : nodeProperty(local, "name");
      if (typeof imported === "string" && typeof localName === "string") {
        tsJestHelpers.set(localName, imported);
      }
    }
  }
  return tsJestHelpers;
}

function tsJestPresetUseRefusal(fileName: string): never {
  throw new Refusal(
    "unsupported-config",
    `Jest config ${fileName} uses a ts-jest preset helper outside the exported config object`,
  );
}

function tsJestPresetOptions(
  argument: AstNodeLike,
  fileName: string,
): Record<string, unknown> {
  const unwrapped = unwrapExpression(argument);
  if (unwrapped.type !== "ObjectExpression") {
    tsJestPresetUseRefusal(fileName);
  }
  const output: Record<string, unknown> = {};
  for (const propertyValue of asArray(nodeProperty(unwrapped, "properties"))) {
    const property = asNode(propertyValue);
    if (
      property === null ||
      (property.type !== "ObjectProperty" && property.type !== "Property") ||
      nodeProperty(property, "computed") === true
    ) {
      tsJestPresetUseRefusal(fileName);
    }
    const name = keyName(nodeProperty(property, "key"));
    const valueNode = asNode(nodeProperty(property, "value"));
    if (name === null || valueNode === null) {
      tsJestPresetUseRefusal(fileName);
    }
    if (!TS_JEST_PRESET_OPTION_NAMES.has(name)) {
      throw new Refusal(
        "unsupported-config",
        `unsupported ts-jest preset helper option: ${name}`,
      );
    }
    const value = staticValue(valueNode);
    if (!value.ok) {
      throw new Refusal(
        "unsupported-config",
        `ts-jest preset helper option ${name} cannot be read statically`,
      );
    }
    output[name] = value.value;
  }
  return output;
}

function parseTsJestPresetHelperCall(
  node: AstNodeLike,
  imports: ReadonlyMap<string, string>,
  fileName: string,
): TsJestPresetHelperUse | null {
  const unwrapped = unwrapExpression(node);
  if (unwrapped.type !== "CallExpression") {
    return null;
  }
  const callee = asNode(nodeProperty(unwrapped, "callee"));
  if (callee?.type !== "Identifier") {
    return null;
  }
  const calleeName = nodeProperty(callee, "name");
  const helper =
    typeof calleeName === "string" ? imports.get(calleeName) : undefined;
  if (helper === undefined) {
    return null;
  }
  const args = asArray(nodeProperty(unwrapped, "arguments"));
  if (args.length > 1) {
    tsJestPresetUseRefusal(fileName);
  }
  const argument = args.length === 0 ? null : asNode(args[0]);
  if (args.length === 1 && argument === null) {
    tsJestPresetUseRefusal(fileName);
  }
  return {
    helper,
    options: argument === null ? {} : tsJestPresetOptions(argument, fileName),
  };
}

function tsJestPresetObject(
  use: TsJestPresetHelperUse,
): Record<string, unknown> {
  const esm = use.helper.endsWith("EsmPreset");
  const tsOptions: Record<string, unknown> = { ...use.options };
  if (esm) {
    tsOptions.useESM = true;
  }
  const tsTransform = ["ts-jest", tsOptions];
  switch (use.helper) {
    case "createDefaultPreset":
      return { transform: { "^.+\\.tsx?$": tsTransform } };
    case "createDefaultEsmPreset":
      return {
        extensionsToTreatAsEsm: [".ts", ".tsx", ".mts"],
        transform: { "^.+\\.m?tsx?$": tsTransform },
      };
    case "createJsWithTsPreset":
      return { transform: { "^.+\\.[tj]sx?$": tsTransform } };
    case "createJsWithTsEsmPreset":
      return {
        extensionsToTreatAsEsm: [".jsx", ".ts", ".tsx", ".mts"],
        transform: { "^.+\\.m?[tj]sx?$": tsTransform },
      };
    case "createJsWithBabelPreset":
      return {
        transform: {
          "^.+\\.jsx?$": "babel-jest",
          "^.+\\.tsx?$": tsTransform,
        },
      };
    case "createJsWithBabelEsmPreset":
      return {
        extensionsToTreatAsEsm: [".jsx", ".ts", ".tsx", ".mts"],
        transform: {
          "^.+\\.m?jsx?$": "babel-jest",
          "^.+\\.m?tsx?$": tsTransform,
        },
      };
    default:
      throw new Error(`unknown ts-jest preset helper: ${use.helper}`);
  }
}

function collectTsJestPresetBindings(
  body: readonly unknown[],
  imports: ReadonlyMap<string, string>,
  fileName: string,
): Map<string, TsJestPresetHelperUse> {
  const bindings = new Map<string, TsJestPresetHelperUse>();
  for (const statementValue of body) {
    const statement = asNode(statementValue);
    if (statement?.type !== "VariableDeclaration") {
      continue;
    }
    for (const declaratorValue of asArray(
      nodeProperty(statement, "declarations"),
    )) {
      const declarator = asNode(declaratorValue);
      const init =
        declarator === null ? null : asNode(nodeProperty(declarator, "init"));
      if (init === null) {
        continue;
      }
      const use = parseTsJestPresetHelperCall(init, imports, fileName);
      if (use === null) {
        continue;
      }
      const id =
        declarator === null ? null : asNode(nodeProperty(declarator, "id"));
      const name = id === null ? undefined : nodeProperty(id, "name");
      if (
        nodeProperty(statement, "kind") !== "const" ||
        id?.type !== "Identifier" ||
        typeof name !== "string"
      ) {
        tsJestPresetUseRefusal(fileName);
      }
      bindings.set(name, use);
    }
  }
  return bindings;
}

function validateTsJestPresetHelperUses(
  collection: core.Collection<unknown>,
  candidate: AstNodeLike,
  context: TsJestPresetContext,
  fileName: string,
): void {
  for (const localName of context.imports.keys()) {
    collection.find(j.Identifier, { name: localName }).forEach((path) => {
      const current = path as AstPathLike;
      const parent = asNode(current.parent?.node);
      if (parent?.type === "ImportSpecifier") {
        return;
      }
      const grandparent = asNode(current.parent?.parent?.node);
      if (
        parent?.type === "CallExpression" &&
        Object.is(nodeProperty(parent, "callee"), current.node)
      ) {
        if (
          grandparent?.type === "VariableDeclarator" &&
          Object.is(nodeProperty(grandparent, "init"), parent)
        ) {
          const id = asNode(nodeProperty(grandparent, "id"));
          const bindingName =
            id === null ? undefined : nodeProperty(id, "name");
          if (
            typeof bindingName === "string" &&
            context.bindings.has(bindingName)
          ) {
            return;
          }
        }
        const host = asNode(current.parent?.parent?.parent?.node);
        if (
          grandparent?.type === "SpreadElement" &&
          Object.is(nodeProperty(grandparent, "argument"), parent) &&
          Object.is(host, candidate)
        ) {
          return;
        }
      }
      tsJestPresetUseRefusal(fileName);
    });
  }
  for (const bindingName of context.bindings.keys()) {
    collection.find(j.Identifier, { name: bindingName }).forEach((path) => {
      const current = path as AstPathLike;
      const parent = asNode(current.parent?.node);
      if (
        parent?.type === "VariableDeclarator" &&
        Object.is(nodeProperty(parent, "id"), current.node)
      ) {
        return;
      }
      const host = asNode(current.parent?.parent?.node);
      if (
        parent?.type === "SpreadElement" &&
        Object.is(nodeProperty(parent, "argument"), current.node) &&
        Object.is(host, candidate)
      ) {
        return;
      }
      tsJestPresetUseRefusal(fileName);
    });
  }
}

function extractObjectLiteral(
  source: string,
  fileName: string,
  rootDirDirnameIsDefault: boolean,
): ExtractedJestObject {
  let collection: core.Collection<unknown>;
  try {
    collection = j(source) as core.Collection<unknown>;
  } catch (error) {
    throw new Refusal(
      "unsupported-config",
      `cannot parse Jest config ${fileName}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const fileNode = asNode(collection.nodes()[0]);
  const program =
    fileNode === null ? null : asNode(nodeProperty(fileNode, "program"));
  const body = asArray(
    program === null ? undefined : nodeProperty(program, "body"),
  );
  const tsJestPresetImports = validateImportDeclarations(body, fileName);
  const tsJestPresetBindings = collectTsJestPresetBindings(
    body,
    tsJestPresetImports,
    fileName,
  );
  const tsJestPresets = {
    imports: tsJestPresetImports,
    bindings: tsJestPresetBindings,
  };
  const declarations = new Map<string, AstNodeLike>();
  const coverageDeclarators = new Map<string, CoverageDeclarator>();

  for (const statementValue of body) {
    const statement = asNode(statementValue);
    if (statement?.type !== "VariableDeclaration") {
      continue;
    }
    for (const declaratorValue of asArray(
      nodeProperty(statement, "declarations"),
    )) {
      const declarator = asNode(declaratorValue);
      const id =
        declarator === null ? null : asNode(nodeProperty(declarator, "id"));
      const init =
        declarator === null ? null : asNode(nodeProperty(declarator, "init"));
      const name = id === null ? undefined : nodeProperty(id, "name");
      if (typeof name === "string" && init !== null && id !== null) {
        declarations.set(name, unwrapExpression(init));
        coverageDeclarators.set(name, {
          id,
          init: unwrapExpression(init),
          kind: nodeProperty(statement, "kind"),
        });
      }
    }
  }

  let candidate: AstNodeLike | null = null;
  for (const statementValue of body) {
    const statement = asNode(statementValue);
    if (statement === null) {
      continue;
    }
    if (statement.type === "ExportDefaultDeclaration") {
      candidate = asNode(nodeProperty(statement, "declaration"));
      break;
    }
    if (statement.type === "ExpressionStatement") {
      const expression = asNode(nodeProperty(statement, "expression"));
      if (expression?.type === "AssignmentExpression") {
        const left = asNode(nodeProperty(expression, "left"));
        const object =
          left === null ? null : asNode(nodeProperty(left, "object"));
        const property =
          left === null ? null : asNode(nodeProperty(left, "property"));
        const objectName =
          object === null ? undefined : nodeProperty(object, "name");
        const propertyName =
          property === null ? undefined : nodeProperty(property, "name");
        if (objectName === "module" && propertyName === "exports") {
          candidate = asNode(nodeProperty(expression, "right"));
          break;
        }
      }
    }
  }

  if (candidate === null) {
    throw new Refusal(
      "unsupported-config",
      `Jest config ${fileName} has no static default export`,
    );
  }

  candidate = unwrapExpression(candidate);
  if (candidate.type === "Identifier") {
    const name = nodeProperty(candidate, "name");
    candidate =
      typeof name === "string" ? (declarations.get(name) ?? null) : null;
  }
  if (candidate === null) {
    throw new Refusal(
      "unsupported-config",
      `Jest config ${fileName} exports a value that cannot be read statically`,
    );
  }

  validateTsJestPresetHelperUses(
    collection,
    candidate,
    tsJestPresets,
    fileName,
  );

  // Only the sole `__dirname` in the file may be read as Jest's default
  // rootDir; any other occurrence, such as an ESM-style `const __dirname`
  // binding, could give it a different value.
  const dirnameIsUnshadowed =
    collection.find(j.Identifier, { name: "__dirname" }).size() === 1;
  const extracted = staticTopLevelObject(
    candidate,
    {
      rootDirDirnameIsDefault: rootDirDirnameIsDefault && dirnameIsUnshadowed,
    },
    coverageDeclarators,
    collection,
    tsJestPresets,
    fileName,
  );
  if (extracted === null) {
    throw new Refusal(
      "unsupported-config",
      `Jest config ${fileName} is not a static object literal`,
    );
  }
  return extracted;
}

const execFileAsync = promisify(execFile);

const EVALUATE_CONFIG_CHILD = String.raw`
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const configPath = process.argv[1];
const outputPath = process.argv[2];
const requireFromConfig = createRequire(configPath);
const resolveFrom = (specifier, fromFile) => {
  try {
    return createRequire(fromFile).resolve(specifier);
  } catch {
    return null;
  }
};
let jestConfigFile = resolveFrom('jest-config', configPath);
if (jestConfigFile === null) {
  const jestFile = resolveFrom('jest', configPath);
  if (jestFile !== null) {
    for (const chain of [['@jest/core'], ['jest-cli'], []]) {
      let containingFile = jestFile;
      let resolved = true;
      for (const specifier of chain) {
        const next = resolveFrom(specifier, containingFile);
        if (next === null) {
          resolved = false;
          break;
        }
        containingFile = next;
      }
      if (!resolved) continue;
      jestConfigFile = resolveFrom('jest-config', containingFile);
      if (jestConfigFile !== null) break;
    }
  }
}
if (jestConfigFile === null) {
  const coreFile = resolveFrom('@jest/core', configPath);
  if (coreFile !== null) {
    jestConfigFile = resolveFrom('jest-config', coreFile);
  }
}
if (jestConfigFile === null) {
  throw new Error('cannot resolve jest-config from the target Jest installation');
}
const jestConfig = requireFromConfig(jestConfigFile);
if (typeof jestConfig.readInitialOptions !== 'function') {
  throw new Error('target jest-config does not export readInitialOptions');
}
const loaded = await jestConfig.readInitialOptions(configPath);
const raw =
  loaded !== null &&
  typeof loaded === 'object' &&
  Object.prototype.hasOwnProperty.call(loaded, 'config')
    ? loaded.config
    : loaded;

const invalidValue = (value, keyPath) => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return null;
  }
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      const invalid = invalidValue(entry, [...keyPath, String(index)]);
      if (invalid !== null) return invalid;
    }
    return null;
  }
  if (typeof value !== 'object') {
    return { key: keyPath.join('.') || '<root>', type: typeof value };
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return {
      key: keyPath.join('.') || '<root>',
      type: value instanceof RegExp ? 'RegExp' : 'class instance',
    };
  }
  for (const [key, entry] of Object.entries(value)) {
    const invalid = invalidValue(entry, [...keyPath, key]);
    if (invalid !== null) return invalid;
  }
  return null;
};

const invalid = invalidValue(raw, []);
writeFileSync(
  outputPath,
  JSON.stringify(
    invalid === null ? { ok: true, config: raw } : { ok: false, invalid },
  ),
);
`;

function staticObjectLiteralRefusal(error: unknown, fileName: string): boolean {
  return (
    error instanceof Refusal &&
    error.reason === "unsupported-config" &&
    error.detail === `Jest config ${fileName} is not a static object literal`
  );
}

async function evaluateComputedConfig(
  repoRoot: string,
  fileName: string,
  source: string,
): Promise<Record<string, unknown>> {
  if (source.includes("process.env")) {
    throw new Refusal(
      "unsupported-config",
      `Jest config ${fileName} uses process.env, so its computed values are environment-dependent`,
    );
  }
  const temporaryDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "parallel-blitz-jest-config-"),
  );
  const outputPath = path.join(temporaryDirectory, "config.json");
  try {
    try {
      await execFileAsync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          EVALUATE_CONFIG_CHILD,
          path.join(repoRoot, fileName),
          outputPath,
        ],
        {
          cwd: repoRoot,
          env: { ...process.env, NODE_OPTIONS: "" },
          timeout: 30_000,
          maxBuffer: 1024 * 1024,
        },
      );
    } catch (error) {
      const stderr =
        typeof error === "object" &&
        error !== null &&
        "stderr" in error &&
        typeof error.stderr === "string"
          ? error.stderr
          : "";
      throw new Refusal(
        "unsupported-config",
        `Jest config ${fileName} could not be evaluated with the target Jest installation: ${stderr.trim() || (error instanceof Error ? error.message : String(error))}`,
      );
    }
    const result = JSON.parse(await fs.readFile(outputPath, "utf8")) as {
      readonly ok: boolean;
      readonly config?: unknown;
      readonly invalid?: { readonly key: string; readonly type: string };
    };
    if (!result.ok) {
      throw new Refusal(
        "unsupported-config",
        `Jest config ${fileName} evaluated to a non-JSON value at ${result.invalid?.key ?? "<root>"} (${result.invalid?.type ?? "unknown type"})`,
      );
    }
    if (
      typeof result.config !== "object" ||
      result.config === null ||
      Array.isArray(result.config)
    ) {
      throw new Refusal(
        "unsupported-config",
        `Jest config ${fileName} did not evaluate to an object`,
      );
    }
    const evaluated = { ...(result.config as Record<string, unknown>) };
    if (
      typeof evaluated.rootDir === "string" &&
      path.isAbsolute(evaluated.rootDir)
    ) {
      const relativeToConfig = path.relative(
        path.dirname(path.join(repoRoot, fileName)),
        evaluated.rootDir,
      );
      if (relativeToConfig === "") {
        delete evaluated.rootDir;
      } else {
        evaluated.rootDir = toPosixPath(relativeToConfig);
      }
    }
    return evaluated;
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

function strings(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  return [];
}

function stringMap(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    output[key] = entry;
  }
  return output;
}

interface ReadJestConfigOptions {
  readonly allowNestedRootDir?: boolean;
  readonly allowComputed?: boolean;
  readonly evaluateComputed?: boolean;
}

interface ExtractedConfigText {
  readonly raw: Record<string, unknown>;
  readonly collectCoverageWhen: CollectCoverageWhen | null;
  readonly computedAtRuntime: boolean;
}

async function extractConfigText(
  text: string,
  fileName: string,
  rootDirDirnameIsDefault: boolean,
  repoRoot: string,
  options: ReadJestConfigOptions | undefined,
): Promise<ExtractedConfigText> {
  try {
    const extracted = extractObjectLiteral(
      text,
      fileName,
      rootDirDirnameIsDefault,
    );
    return {
      raw: extracted.raw,
      collectCoverageWhen: extracted.collectCoverageWhen,
      computedAtRuntime: false,
    };
  } catch (error) {
    if (!staticObjectLiteralRefusal(error, fileName)) {
      throw error;
    }
    if (options?.evaluateComputed === true) {
      return {
        raw: await evaluateComputedConfig(repoRoot, fileName, text),
        collectCoverageWhen: null,
        computedAtRuntime: true,
      };
    }
    if (options?.allowComputed === true) {
      return {
        raw: {},
        collectCoverageWhen: null,
        computedAtRuntime: true,
      };
    }
    throw error;
  }
}

const CONFIG_FILES = [
  "jest.config.ts",
  "jest.config.js",
  "jest.config.mjs",
  "jest.config.cjs",
  "jest.config.json",
];

/** The major version a Jest dependency range starts at, such as 28 for "^28.1.3". */
export function jestMajorVersion(version: string | null): number | null {
  const match = version === null ? null : /\d+/.exec(version);
  return match === null ? null : Number(match[0]);
}

export async function readJestConfig(
  repoRoot: string,
  configFile?: string,
  options?: ReadJestConfigOptions,
): Promise<JestConfigInfo> {
  const packagePath = path.join(repoRoot, "package.json");
  const packageText = await readTextIfExists(packagePath);
  if (packageText === null) {
    throw new Refusal("out-of-scope", "package.json is missing");
  }
  const packageJson = JSON.parse(packageText) as Record<string, unknown>;

  let source: JestConfigInfo["source"] = "default";
  let configPath: string | null = null;
  let raw: Record<string, unknown> = {};
  let collectCoverageWhen: CollectCoverageWhen | null = null;
  let computedAtRuntime = false;

  if (configFile !== undefined) {
    const text = await readTextIfExists(path.join(repoRoot, configFile));
    if (text === null) {
      throw new Refusal(
        "unsupported-config",
        `Jest config ${configFile} named by --config is missing`,
      );
    }
    const configIsAtRepoRoot = path.posix.dirname(configFile) === ".";
    if (configFile.endsWith(".json")) {
      raw = JSON.parse(text) as Record<string, unknown>;
    } else {
      const extracted = await extractConfigText(
        text,
        configFile,
        configIsAtRepoRoot,
        repoRoot,
        options,
      );
      raw = extracted.raw;
      collectCoverageWhen = extracted.collectCoverageWhen;
      computedAtRuntime = extracted.computedAtRuntime;
    }
    source = "file";
    configPath = configFile;
  } else {
    for (const fileName of CONFIG_FILES) {
      const candidate = path.join(repoRoot, fileName);
      if (!(await pathExists(candidate))) {
        continue;
      }
      const text = await readTextIfExists(candidate);
      if (text === null) {
        continue;
      }
      const configIsAtRepoRoot =
        path.dirname(path.relative(repoRoot, candidate)) === ".";
      if (fileName.endsWith(".json")) {
        raw = JSON.parse(text) as Record<string, unknown>;
      } else {
        const extracted = await extractConfigText(
          text,
          fileName,
          configIsAtRepoRoot,
          repoRoot,
          options,
        );
        raw = extracted.raw;
        collectCoverageWhen = extracted.collectCoverageWhen;
        computedAtRuntime = extracted.computedAtRuntime;
      }
      source = "file";
      configPath = toPosixPath(fileName);
      break;
    }
  }

  if (
    source === "default" &&
    typeof packageJson.jest === "object" &&
    packageJson.jest !== null
  ) {
    raw = packageJson.jest as Record<string, unknown>;
    source = "package";
    configPath = "package.json";
  }

  if (
    configFile !== undefined &&
    path.posix.dirname(configFile) !== "." &&
    source === "file"
  ) {
    const configuredRootDir =
      typeof raw.rootDir === "string" ? raw.rootDir : ".";
    const resolvedRootDir = path.resolve(
      repoRoot,
      path.posix.dirname(configFile),
      configuredRootDir,
    );
    if (resolvedRootDir === path.resolve(repoRoot)) {
      delete raw.rootDir;
    } else {
      const relativeRootDir = toPosixPath(
        path.relative(repoRoot, resolvedRootDir),
      );
      if (
        options?.allowNestedRootDir === true &&
        relativeRootDir !== "" &&
        relativeRootDir !== ".." &&
        !relativeRootDir.startsWith("../")
      ) {
        raw.rootDir = relativeRootDir;
      } else {
        throw new Refusal(
          "unsupported-config",
          `Jest config ${configFile} resolves rootDir to ${relativeRootDir}, not the repo root`,
        );
      }
    }
  }

  const dependencyFields = [
    packageJson.dependencies,
    packageJson.devDependencies,
    packageJson.peerDependencies,
  ];
  let jestVersion: string | null = null;
  for (const field of dependencyFields) {
    if (typeof field !== "object" || field === null) continue;
    const range = (field as Record<string, unknown>).jest;
    if (typeof range === "string") {
      jestVersion = resolveCatalogRange(repoRoot, "jest", range);
      break;
    }
  }
  const rootDir = typeof raw.rootDir === "string" ? raw.rootDir : ".";
  const split = splitUntranslatableJestConfig(raw, { repoRoot, rootDir });
  raw = split.raw;
  const environment =
    typeof raw.testEnvironment === "string" ? raw.testEnvironment : "node";
  return {
    source,
    configPath,
    environment,
    setupFiles: strings(raw.setupFiles),
    setupFilesAfterEnv: strings(raw.setupFilesAfterEnv),
    testMatch: strings(raw.testMatch),
    testRegex: strings(raw.testRegex),
    testPathIgnorePatterns: strings(raw.testPathIgnorePatterns),
    modulePathIgnorePatterns: strings(raw.modulePathIgnorePatterns),
    roots: strings(raw.roots),
    moduleFileExtensions: strings(raw.moduleFileExtensions),
    moduleDirectories: strings(raw.moduleDirectories),
    modulePaths: strings(raw.modulePaths),
    jestVersion,
    moduleNameMapper: stringMap(raw.moduleNameMapper),
    rootDir,
    usesGlobals: raw.globals !== false,
    collectCoverageWhen,
    ...(computedAtRuntime ? { computedAtRuntime } : {}),
    raw,
    gaps: split.gaps,
  };
}
