/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-non-null-assertion -- jscodeshift and TypeScript AST nodes are untyped here */
import path from "node:path";
import { builtinModules } from "node:module";
import jscodeshift from "jscodeshift";
import { parseConfigFileTextToJson } from "typescript";
import { listFilesRecursive, readTextIfExists } from "./fs-utils.js";
import { readJestConfig } from "./jest-config.js";

const tsParser = jscodeshift.withParser("ts");
const tsxParser = jscodeshift.withParser("tsx");

function parserFor(filePath: string): any {
  return [".tsx", ".jsx"].includes(path.posix.extname(filePath))
    ? tsxParser
    : tsParser;
}

function parseSourceWithFallback(source: string, filePath: string): any {
  const preferred = parserFor(filePath);
  const alternate = preferred === tsxParser ? tsParser : tsxParser;
  for (const parser of [preferred, alternate]) {
    try {
      return parser(source);
    } catch {
      continue;
    }
  }
  return null;
}
export const TEST_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);
export const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  "bundleDependencies",
  "bundledDependencies",
];
const JEST_OWN = /^(?:jest|ts-jest|babel-jest|jest-.+|@jest\/.+|@types\/jest)$/;
const REMOVED_JEST_PACKAGES = [
  "jest",
  "ts-jest",
  "babel-jest",
  "@types/jest",
  "@jest/globals",
  "jest-environment-jsdom",
  "jest-environment-node",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : (parts[0] ?? specifier);
}

function literalString(node: any): string | null {
  return ["Literal", "StringLiteral"].includes(node?.type) &&
    typeof node.value === "string"
    ? node.value
    : null;
}

function isMember(node: any, object: string, property?: string): boolean {
  return (
    node?.type === "MemberExpression" &&
    node.object?.type === "Identifier" &&
    node.object.name === object &&
    node.property?.type === "Identifier" &&
    (property === undefined || node.property.name === property) &&
    node.computed !== true
  );
}

function mapperKeys(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (!isRecord(raw) || !isRecord(raw.moduleNameMapper)) return out;
  for (const key of Object.keys(raw.moduleNameMapper)) {
    const match = /^\^?(@?[^/$(]+(?:\/[^/$(]+)?)/u.exec(key);
    if (match?.[1] !== undefined) out.add(packageName(match[1]));
  }
  return out;
}

async function tsconfigPathKeys(
  repoRoot: string,
  files: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const relative of files) {
    if (!path.posix.basename(relative).startsWith("tsconfig")) continue;
    const text = await readTextIfExists(path.join(repoRoot, relative));
    if (text === null) continue;
    const pathsMatch = /"paths"\s*:\s*\{([\s\S]*?)\}/u.exec(text);
    if (pathsMatch === null) continue;
    for (const match of pathsMatch[1]!.matchAll(/"([^"]+)"\s*:/g)) {
      const key = match[1]!.replace(/\/?\*$/u, "");
      if (!key.startsWith(".") && key.length > 0) out.add(packageName(key));
    }
  }
  return out;
}

function isTsconfigJson(relative: string): boolean {
  const basename = path.posix.basename(relative);
  return basename.startsWith("tsconfig") && basename.endsWith(".json");
}

function typesPackageName(entry: string): string | null {
  if (
    entry === "jest" ||
    entry.startsWith("vitest") ||
    entry.startsWith(".") ||
    entry.startsWith("/")
  ) {
    return null;
  }
  if (entry.startsWith("@")) {
    const [scope, name] = entry.split("/");
    if (scope !== undefined && name !== undefined && name !== "") {
      return `@types/${scope.slice(1)}__${name}`;
    }
  }
  return `@types/${entry}`;
}

async function tsconfigTypesPackages(
  repoRoot: string,
  files: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const relative of files) {
    if (!isTsconfigJson(relative)) continue;
    const text = await readTextIfExists(path.join(repoRoot, relative));
    if (text === null) continue;
    let parsed: ReturnType<typeof parseConfigFileTextToJson>;
    try {
      parsed = parseConfigFileTextToJson(relative, text);
    } catch {
      continue;
    }
    if (parsed.error !== undefined || !isRecord(parsed.config)) continue;
    const compilerOptions = parsed.config.compilerOptions;
    if (!isRecord(compilerOptions) || !Array.isArray(compilerOptions.types)) {
      continue;
    }
    for (const entry of compilerOptions.types) {
      if (typeof entry !== "string") continue;
      const name = typesPackageName(entry);
      if (name !== null) out.add(name);
    }
  }
  return out;
}

async function rootTsconfigAutoIncludesTypes(
  repoRoot: string,
): Promise<boolean> {
  const text = await readTextIfExists(path.join(repoRoot, "tsconfig.json"));
  if (text === null) return false;
  let parsed: ReturnType<typeof parseConfigFileTextToJson>;
  try {
    parsed = parseConfigFileTextToJson("tsconfig.json", text);
  } catch {
    return false;
  }
  if (parsed.error !== undefined || !isRecord(parsed.config)) return false;
  const compilerOptions = parsed.config.compilerOptions;
  if (!isRecord(compilerOptions)) return true;
  return !("types" in compilerOptions);
}

async function removedJestTypesPackages(
  repoRoot: string,
  declared: ReadonlySet<string>,
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!(await rootTsconfigAutoIncludesTypes(repoRoot))) return out;
  for (const name of REMOVED_JEST_PACKAGES) {
    if (!declared.has(name)) continue;
    const text = await readTextIfExists(
      path.join(repoRoot, "node_modules", ...name.split("/"), "package.json"),
    );
    if (text === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (!isRecord(parsed) || !isRecord(parsed.dependencies)) continue;
    for (const dependency of Object.keys(parsed.dependencies)) {
      if (
        dependency.startsWith("@types/") &&
        dependency !== "@types/jest" &&
        !declared.has(dependency)
      ) {
        out.add(dependency);
      }
    }
  }
  return out;
}

function collectSpecifiersFallback(source: string): string[] {
  const out = new Set<string>();
  const patterns = [
    /\brequire\s*\(\s*(["'])([^"']+)\1/g,
    /\brequire\.resolve\s*\(\s*(["'])([^"']+)\1/g,
    /\bimport\s*\(\s*(["'])([^"']+)\1/g,
    /\b(?:jest|vi)\.(?:mock|doMock|unmock|doUnmock|requireMock|requireActual)\s*\(\s*(["'])([^"']+)\1/g,
    /\bimport\s+[^=\n]+?=\s*require\s*\(\s*(["'])([^"']+)\1/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) out.add(match[2]!);
  }
  for (const match of source.matchAll(
    /^\s*import\s+(?!type\b)(?:[^'";]+?\s+from\s+)?(["'])([^"']+)\1/gm,
  )) {
    const clause = match[0];
    const brace = /\{([^}]*)\}/.exec(clause);
    const onlyTypes =
      brace !== null &&
      brace[1]!
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
        .every((part) => part.startsWith("type "));
    if (!onlyTypes) out.add(match[2]!);
  }
  for (const match of source.matchAll(
    /^\s*export\s+(?!type\b)[^'";]*?\s+from\s+(["'])([^"']+)\1/gm,
  )) {
    out.add(match[2]!);
  }
  return [...out];
}
export function collectSpecifiers(source: string, filePath: string): string[] {
  const root = parseSourceWithFallback(source, filePath);
  if (root === null) {
    return collectSpecifiersFallback(source);
  }
  const out: string[] = [];
  root.find(jscodeshift.ImportDeclaration).forEach((path: any) => {
    const specifiers = path.node.specifiers ?? [];
    const onlyInlineTypes =
      specifiers.length > 0 &&
      specifiers.every((specifier: any) => specifier.importKind === "type");
    if (path.node.importKind !== "type" && !onlyInlineTypes) {
      const value = literalString(path.node.source);
      if (value !== null) out.push(value);
    }
  });
  root.find(jscodeshift.TSImportEqualsDeclaration).forEach((path: any) => {
    const value = literalString(path.node.moduleReference?.expression);
    if (value !== null) out.push(value);
  });
  root.find(jscodeshift.ExportNamedDeclaration).forEach((path: any) => {
    if (path.node.exportKind !== "type") {
      const value = literalString(path.node.source);
      if (value !== null) out.push(value);
    }
  });
  root.find(jscodeshift.ExportAllDeclaration).forEach((path: any) => {
    if (path.node.exportKind !== "type") {
      const value = literalString(path.node.source);
      if (value !== null) out.push(value);
    }
  });
  root.find(jscodeshift.CallExpression).forEach((path: any) => {
    const node = path.node;
    const first = literalString(node.arguments?.[0]);
    if (first === null) return;
    if (node.callee?.type === "Import") {
      out.push(first);
      return;
    }
    if (
      (node.callee?.type === "Identifier" && node.callee.name === "require") ||
      isMember(node.callee, "require", "resolve")
    ) {
      out.push(first);
      return;
    }
    if (
      node.callee?.type === "MemberExpression" &&
      node.callee.object?.type === "Identifier" &&
      ["jest", "vi"].includes(node.callee.object.name) &&
      node.callee.property?.type === "Identifier" &&
      [
        "mock",
        "doMock",
        "unmock",
        "doUnmock",
        "requireMock",
        "requireActual",
      ].includes(node.callee.property.name)
    ) {
      out.push(first);
    }
  });
  return out;
}

export async function findUndeclaredPackages(
  repoRoot: string,
): Promise<string[]> {
  const files = await listFilesRecursive(repoRoot);
  const packageText = await readTextIfExists(
    path.join(repoRoot, "package.json"),
  );
  const packageJson =
    packageText === null
      ? {}
      : (JSON.parse(packageText) as Record<string, unknown>);
  const declared = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = packageJson[field];
    if (isRecord(dependencies)) {
      for (const name of Object.keys(dependencies)) declared.add(name);
    } else if (Array.isArray(dependencies)) {
      for (const name of dependencies)
        if (typeof name === "string") declared.add(name);
    }
  }
  if (typeof packageJson.name === "string") declared.add(packageJson.name);
  const builtins = new Set([
    ...builtinModules,
    ...builtinModules.map((name) => `node:${name}`),
  ]);
  const config = await readJestConfig(repoRoot, undefined, {
    evaluateComputed: true,
  });
  const mapped = mapperKeys(config.raw);
  const paths = await tsconfigPathKeys(repoRoot, files);
  const typesPackages = await tsconfigTypesPackages(repoRoot, files);
  const found = new Set<string>();
  for (const name of typesPackages) {
    if (!declared.has(name)) found.add(name);
  }
  for (const name of await removedJestTypesPackages(repoRoot, declared)) {
    found.add(name);
  }
  for (const relative of files) {
    const extension = path.posix.extname(relative);
    if (!TEST_EXTENSIONS.has(extension) || relative.endsWith(".d.ts")) continue;
    const source = await readTextIfExists(path.join(repoRoot, relative));
    if (source === null) continue;
    for (const specifier of collectSpecifiers(source, relative)) {
      if (builtins.has(specifier)) {
        if (!declared.has("@types/node")) found.add("@types/node");
        continue;
      }
      if (
        specifier.startsWith(".") ||
        specifier.startsWith("/") ||
        /^[A-Za-z]:[\/]/u.test(specifier) ||
        specifier.startsWith("#")
      ) {
        continue;
      }
      const name = packageName(specifier);
      if (
        !declared.has(name) &&
        !mapped.has(name) &&
        !paths.has(name) &&
        !JEST_OWN.test(name)
      ) {
        found.add(name);
      }
    }
  }
  return [...found].sort();
}
