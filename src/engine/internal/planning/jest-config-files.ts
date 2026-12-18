import path from "node:path";
import type {
  JestCoexistMigration,
  TestCommand,
} from "../../../contracts/index.js";
import { Refusal } from "../../../contracts/index.js";
import {
  normalizeRelativePath,
  readTextIfExists,
  toPosixPath,
} from "../fs-utils.js";
import { readJestConfig, type JestConfigInfo } from "../jest-config.js";
import { selectsTestFile } from "../test-selection.js";
import { clearCacheOnlyJestArgs, j, stringList } from "./common.js";

function shellWords(input: string): string[] {
  const out: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of input.matchAll(pattern)) {
    out.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return out;
}

export function jestInvocationConfigs(script: string): (string | null)[] {
  const configs: (string | null)[] = [];
  const commandPattern =
    /(?:^|[\s;&|])(?:node\s+(?:-{1,2}[^\s;&|]+\s+)*)?(?:(?:\.\/)?node_modules\/jest\/bin\/jest\.js|(?:\.\/)?node_modules\/\.bin\/jest|jest)(?:\s+([^;&|]*)|(?=\s*(?:[;&|]|$)))/g;
  for (const match of script.matchAll(commandPattern)) {
    const args = shellWords(match[1] ?? "");
    if (clearCacheOnlyJestArgs(args)) continue;
    let config: string | null = null;
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index];
      if ((arg === "-c" || arg === "--config") && args[index + 1]) {
        config = args[index + 1] ?? null;
        index += 1;
      } else if (arg?.startsWith("--config=")) {
        config = arg.slice("--config=".length);
      }
    }
    configs.push(config);
  }
  return configs;
}

function normalizeJestConfigFile(value: string): string {
  let normalized = path.posix.normalize(value);
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  return normalized;
}

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jscodeshift and TypeScript AST nodes are untyped here */
function unwrapConfigExpression(node: any): any {
  let current = node;
  for (;;) {
    if (
      current?.type === "TSAsExpression" ||
      current?.type === "TSTypeAssertion" ||
      current?.type === "TSSatisfiesExpression" ||
      current?.type === "ParenthesizedExpression"
    ) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

function staticConfigString(node: any): string | null {
  const unwrapped = unwrapConfigExpression(node);
  return (unwrapped?.type === "StringLiteral" ||
    unwrapped?.type === "Literal") &&
    typeof unwrapped.value === "string"
    ? unwrapped.value
    : null;
}

function staticConfigStringArray(node: any): string[] | null {
  const unwrapped = unwrapConfigExpression(node);
  if (unwrapped?.type !== "ArrayExpression") return null;
  const values: string[] = [];
  for (const element of unwrapped.elements ?? []) {
    const value = staticConfigString(element);
    if (value === null) return null;
    values.push(value);
  }
  return values;
}

function configPropertyName(node: any): string | null {
  if (node?.type === "Identifier") return node.name;
  if (
    (node?.type === "StringLiteral" || node?.type === "Literal") &&
    typeof node.value === "string"
  ) {
    return node.value;
  }
  return null;
}

function selectionOverrideValue(key: string, node: any): unknown {
  if (key === "rootDir") return staticConfigString(node);
  return staticConfigStringArray(node);
}

const SECONDARY_SELECTION_KEYS = new Set([
  "moduleFileExtensions",
  "modulePathIgnorePatterns",
  "rootDir",
  "roots",
  "testMatch",
  "testPathIgnorePatterns",
  "testRegex",
]);

function resolveImportedPrimaryConfig(
  specifier: string,
  secondaryConfig: string,
  primaryConfig: string,
): boolean {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return false;
  const base = normalizeRelativePath(
    path.posix.join(path.posix.dirname(secondaryConfig), specifier),
  );
  const candidates = [
    base,
    `${base}.js`,
    `${base}.ts`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}.json`,
    path.posix.join(base, "index.js"),
    path.posix.join(base, "index.ts"),
  ];
  return candidates.includes(primaryConfig);
}

function configStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return stringList(value);
}

function secondaryConfigInfo(
  repoRoot: string,
  secondaryConfig: string,
  primary: JestConfigInfo,
  overrides: Record<string, unknown>,
): JestConfigInfo | null {
  const raw: Record<string, unknown> = { ...primary.raw, ...overrides };
  const configuredRootDir = typeof raw.rootDir === "string" ? raw.rootDir : ".";
  const resolvedRootDir = path.resolve(
    repoRoot,
    path.posix.dirname(secondaryConfig),
    configuredRootDir,
  );
  const relativeRootDir = toPosixPath(path.relative(repoRoot, resolvedRootDir));
  if (
    relativeRootDir === ".." ||
    relativeRootDir.startsWith("../") ||
    path.isAbsolute(relativeRootDir)
  ) {
    return null;
  }
  if (relativeRootDir === "") {
    delete raw.rootDir;
  } else {
    raw.rootDir = relativeRootDir;
  }
  const rootDir = typeof raw.rootDir === "string" ? raw.rootDir : ".";
  return {
    ...primary,
    configPath: secondaryConfig,
    testMatch: configStrings(raw.testMatch),
    testRegex: configStrings(raw.testRegex),
    testPathIgnorePatterns: configStrings(raw.testPathIgnorePatterns),
    modulePathIgnorePatterns: configStrings(raw.modulePathIgnorePatterns),
    roots: configStrings(raw.roots),
    moduleFileExtensions: configStrings(raw.moduleFileExtensions),
    rootDir,
    raw,
  };
}

async function readInheritedSecondaryConfig(
  repoRoot: string,
  secondaryConfig: string,
  primary: JestConfigInfo,
): Promise<JestConfigInfo | null> {
  if (primary.configPath === null || primary.configPath === "package.json") {
    return null;
  }
  const primaryConfigPath = primary.configPath;
  const source = await readTextIfExists(path.join(repoRoot, secondaryConfig));
  if (source === null) return null;
  let root: any;
  try {
    root = j(source);
  } catch {
    return null;
  }
  const bindingNames: string[] = [];
  root.find(j.ImportDeclaration).forEach((importPath: any) => {
    const specifier = importPath.node.source?.value;
    if (
      typeof specifier !== "string" ||
      !resolveImportedPrimaryConfig(
        specifier,
        secondaryConfig,
        primaryConfigPath,
      )
    ) {
      return;
    }
    for (const imported of importPath.node.specifiers ?? []) {
      if (
        ["ImportDefaultSpecifier", "ImportNamespaceSpecifier"].includes(
          imported.type,
        ) &&
        typeof imported.local?.name === "string"
      ) {
        bindingNames.push(imported.local.name);
      }
    }
  });
  root.find(j.VariableDeclaration).forEach((declarationPath: any) => {
    if (declarationPath.parent?.node?.type !== "Program") return;
    const declaration = declarationPath.node;
    if ((declaration.declarations ?? []).length !== 1) return;
    const declarator = declaration.declarations[0];
    const init = declarator?.init;
    const specifierNode = init?.arguments?.[0];
    const specifier =
      (specifierNode?.type === "StringLiteral" ||
        specifierNode?.type === "Literal") &&
      typeof specifierNode.value === "string"
        ? specifierNode.value
        : null;
    if (
      declarator?.id?.type !== "Identifier" ||
      init?.type !== "CallExpression" ||
      init.callee?.type !== "Identifier" ||
      init.callee.name !== "require" ||
      (init.arguments ?? []).length !== 1 ||
      specifier === null ||
      !resolveImportedPrimaryConfig(
        specifier,
        secondaryConfig,
        primaryConfigPath,
      )
    ) {
      return;
    }
    bindingNames.push(declarator.id.name);
  });
  const binding = bindingNames[0];
  if (binding === undefined) return null;

  const overrides: Record<string, unknown> = {};
  const parseState = { malformed: false, exportShape: false };
  root.find(j.AssignmentExpression).forEach((assignmentPath: any) => {
    const left = assignmentPath.node.left;
    if (
      left?.type === "MemberExpression" &&
      left.object?.type === "Identifier" &&
      left.object.name === "module" &&
      left.computed !== true &&
      configPropertyName(left.property) === "exports"
    ) {
      const exported = unwrapConfigExpression(assignmentPath.node.right);
      if (exported?.type === "Identifier" && exported.name === binding) {
        parseState.exportShape = true;
        return;
      }
      if (exported?.type !== "ObjectExpression") return;
      let inheritsPrimary = false;
      for (const property of exported.properties ?? []) {
        if (property?.type === "SpreadElement") {
          if (
            property.argument?.type === "Identifier" &&
            property.argument.name === binding
          ) {
            inheritsPrimary = true;
          }
          continue;
        }
        if (
          property?.type !== "ObjectProperty" &&
          property?.type !== "Property"
        ) {
          continue;
        }
        const key = configPropertyName(property.key);
        if (key === null || !SECONDARY_SELECTION_KEYS.has(key)) continue;
        const value = selectionOverrideValue(key, property.value);
        if (value === null) {
          parseState.malformed = true;
        } else {
          overrides[key] = value;
        }
      }
      parseState.exportShape = inheritsPrimary;
      return;
    }
    if (
      left?.type !== "MemberExpression" ||
      left.object?.type !== "Identifier" ||
      left.object.name !== binding ||
      left.computed === true
    ) {
      return;
    }
    const key = configPropertyName(left.property);
    if (key === null || !SECONDARY_SELECTION_KEYS.has(key)) return;
    const value = selectionOverrideValue(key, assignmentPath.node.right);
    if (value === null) {
      parseState.malformed = true;
    } else {
      overrides[key] = value;
    }
  });

  root.find(j.ExportDefaultDeclaration).forEach((exportPath: any) => {
    const declaration = unwrapConfigExpression(exportPath.node.declaration);
    if (declaration?.type === "Identifier" && declaration.name === binding) {
      parseState.exportShape = true;
      return;
    }
    if (declaration?.type !== "ObjectExpression") return;
    let inheritsPrimary = false;
    for (const property of declaration.properties ?? []) {
      if (property?.type === "SpreadElement") {
        if (
          property.argument?.type === "Identifier" &&
          property.argument.name === binding
        ) {
          inheritsPrimary = true;
        }
        continue;
      }
      if (
        property?.type !== "ObjectProperty" &&
        property?.type !== "Property"
      ) {
        continue;
      }
      const key = configPropertyName(property.key);
      if (key === null || !SECONDARY_SELECTION_KEYS.has(key)) continue;
      const value = selectionOverrideValue(key, property.value);
      if (value === null) {
        parseState.malformed = true;
      } else {
        overrides[key] = value;
      }
    }
    parseState.exportShape = inheritsPrimary;
  });
  if (!parseState.exportShape || parseState.malformed) return null;
  return secondaryConfigInfo(repoRoot, secondaryConfig, primary, overrides);
}

/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */

async function readSecondaryConfig(
  repoRoot: string,
  secondaryConfig: string,
  primary: JestConfigInfo,
): Promise<JestConfigInfo | null> {
  try {
    return await readJestConfig(repoRoot, secondaryConfig, {
      allowNestedRootDir: true,
    });
  } catch {
    return readInheritedSecondaryConfig(repoRoot, secondaryConfig, primary);
  }
}

function overlappingTestFiles(
  files: readonly string[],
  primary: JestConfigInfo,
  secondary: JestConfigInfo,
): string[] {
  const primaryTests = new Set(
    files.filter((file) => selectsTestFile(file, primary)),
  );
  return files.filter(
    (file) => selectsTestFile(file, secondary) && primaryTests.has(file),
  );
}

function differentJestConfigRefusal(): never {
  throw new Refusal(
    "unsupported-test-script",
    "package.json scripts run Jest with different --config files",
  );
}

export async function assertSingleJestConfigFile(
  repoRoot: string,
  scripts: Record<string, unknown>,
  testCommand: TestCommand,
  primaryConfig: JestConfigInfo,
  files: readonly string[],
  primarySelectionUnknown = false,
): Promise<JestCoexistMigration | undefined> {
  const expected =
    testCommand.jestConfigFile ??
    (primaryConfig.source === "file" ? primaryConfig.configPath : null);
  if (expected === null) return undefined;
  const primaryConfigIsExplicit = testCommand.jestConfigFile !== undefined;
  const usesPrimaryConfig = (configFile: string | null): boolean =>
    configFile === null
      ? !primaryConfigIsExplicit
      : normalizeJestConfigFile(configFile) === expected;
  const testScriptName = testCommand.script ?? "test";
  if (Object.prototype.hasOwnProperty.call(scripts, "test:jest")) {
    for (const [name, value] of Object.entries(scripts)) {
      if (name === testScriptName || typeof value !== "string") continue;
      for (const configFile of jestInvocationConfigs(value)) {
        if (!usesPrimaryConfig(configFile)) {
          throw new Refusal(
            "unsupported-test-script",
            'package.json script "test:jest" already exists',
          );
        }
      }
    }
  }
  let coexist: JestCoexistMigration | undefined;
  for (const [name, value] of Object.entries(scripts)) {
    if (name === testScriptName || typeof value !== "string") continue;
    for (const configFile of jestInvocationConfigs(value)) {
      if (usesPrimaryConfig(configFile)) {
        continue;
      }
      if (coexist !== undefined || configFile === null) {
        differentJestConfigRefusal();
      }
      const secondaryConfigFile = normalizeJestConfigFile(configFile);
      const secondaryConfig = await readSecondaryConfig(
        repoRoot,
        secondaryConfigFile,
        primaryConfig,
      );
      if (secondaryConfig === null) differentJestConfigRefusal();
      if (
        !primarySelectionUnknown &&
        overlappingTestFiles(files, primaryConfig, secondaryConfig).length > 0
      ) {
        differentJestConfigRefusal();
      }
      coexist = {
        secondaryScript: name,
        secondaryCommand: value,
        secondaryConfig: secondaryConfigFile,
        primaryConfig: primaryConfig.configPath ?? "package.json",
      };
    }
  }
  if (
    coexist !== undefined &&
    Object.prototype.hasOwnProperty.call(scripts, "test:jest")
  ) {
    throw new Refusal(
      "unsupported-test-script",
      'package.json script "test:jest" already exists',
    );
  }
  return coexist;
}
