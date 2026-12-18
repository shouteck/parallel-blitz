import path from "node:path";

import { Refusal } from "../../contracts/index.js";
import { normalizeRelativePath } from "./fs-utils.js";
import picomatch from "picomatch";

import { matchesGlob } from "./glob.js";
import type { JestConfigInfo } from "./jest-config.js";

const DEFAULT_MODULE_FILE_EXTENSIONS = [
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "mts",
  "cts",
  "tsx",
  "json",
  "node",
];
const JEST30_DEFAULT_TEST_MATCH = [
  "**/__tests__/**/*.?([mc])[jt]s?(x)",
  "**/?(*.)+(spec|test).?([mc])[jt]s?(x)",
];
const JEST29_DEFAULT_TEST_MATCH = [
  "**/__tests__/**/*.[jt]s?(x)",
  "**/?(*.)+(spec|test).[jt]s?(x)",
];
const JEST29_DEFAULT_MODULE_FILE_EXTENSIONS = [
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "json",
  "node",
];
const JEST_DEFAULT_IGNORE = ["/node_modules/"];
const VITEST_DEFAULT_EXCLUDE = ["**/node_modules/**", "**/.git/**"];

export interface VitestSelection {
  readonly include: string[];
  readonly exclude: string[];
  readonly customized: boolean;
  readonly writesExclude: boolean;
}

function unsupported(setting: string): never {
  throw new Refusal(
    "unsupported-config",
    `${setting} can't be translated exactly`,
  );
}

function hasGlobCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if ("[](){}?*+".includes(value[index] ?? "")) return true;
  }
  return /[!@?*+]\(/.test(value);
}

function legacyDefaultTestFile(relativePath: string): boolean {
  const extension = path.posix.extname(relativePath);
  if (
    ![".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts"].includes(
      extension,
    )
  ) {
    return false;
  }
  const base = path.posix.basename(relativePath, extension);
  if (
    /(^|\/)(?:__tests__)(?:\/|$)/.test(relativePath) &&
    !relativePath.endsWith(".d.ts")
  ) {
    return true;
  }
  return /(?:^|\.)(?:test|spec)$/.test(base) && !relativePath.endsWith(".d.ts");
}

function rootDirPath(config: JestConfigInfo): string {
  if (hasGlobCharacters(config.rootDir)) unsupported("rootDir");
  const root = normalizeRelativePath(config.rootDir || ".");
  return root === "." ? "" : root;
}

function resolveRoot(config: JestConfigInfo, value: string): string {
  if (hasGlobCharacters(value)) unsupported("roots");
  const rootDir = rootDirPath(config);
  let root = value;
  if (root.startsWith("<rootDir>")) {
    root = path.posix.join(
      rootDir,
      root.slice("<rootDir>".length).replace(/^\/+/, ""),
    );
  } else if (path.posix.isAbsolute(root)) {
    unsupported("roots");
  } else {
    root = path.posix.join(rootDir, root);
  }
  root = normalizeRelativePath(root);
  if (root === ".") return "";
  if (root.startsWith("../") || root === ".." || path.posix.isAbsolute(root)) {
    unsupported("roots");
  }
  return root;
}

export function selectionRoots(config: JestConfigInfo): string[] {
  const configured = config.roots.length > 0 ? config.roots : ["<rootDir>"];
  const roots = [
    ...new Set(configured.map((root) => resolveRoot(config, root))),
  ];
  const collapsed = roots.filter(
    (root) =>
      !roots.some(
        (other) =>
          other !== root &&
          (other === "" || root === other || root.startsWith(`${other}/`)),
      ),
  );
  return collapsed.sort();
}

function hasSelectionSetting(config: JestConfigInfo): boolean {
  return (
    config.testMatch.length > 0 ||
    config.testRegex.length > 0 ||
    config.roots.length > 0 ||
    Object.prototype.hasOwnProperty.call(config.raw, "rootDir") ||
    Object.prototype.hasOwnProperty.call(
      config.raw,
      "testPathIgnorePatterns",
    ) ||
    config.modulePathIgnorePatterns.length > 0 ||
    config.moduleFileExtensions.length > 0
  );
}
function jestMajor(config: JestConfigInfo): 29 | 30 {
  const m = config.jestVersion?.match(/(?:^|[^0-9])(29|30)(?:\.|$)/);
  if (m) return Number(m[1]) as 29 | 30;
  if (hasSelectionSetting(config)) unsupported("jest version range");
  return 30;
}
function defaultModuleFileExtensions(
  config: JestConfigInfo,
): readonly string[] {
  return jestMajor(config) === 29
    ? JEST29_DEFAULT_MODULE_FILE_EXTENSIONS
    : DEFAULT_MODULE_FILE_EXTENSIONS;
}
function defaultTestMatch(config: JestConfigInfo): readonly string[] {
  return jestMajor(config) === 29
    ? JEST29_DEFAULT_TEST_MATCH
    : JEST30_DEFAULT_TEST_MATCH;
}
function configuredModuleFileExtensions(config: JestConfigInfo): string[] {
  return config.moduleFileExtensions.length > 0
    ? [...config.moduleFileExtensions]
    : [...defaultModuleFileExtensions(config)];
}

function absoluteRootDir(config: JestConfigInfo): string {
  const root = rootDirPath(config);
  return root === "" ? "/repo" : `/repo/${root}`;
}

function absolutePath(config: JestConfigInfo, relativePath: string): string {
  return `/repo/${normalizeRelativePath(relativePath)}`;
}

function regexForJest(config: JestConfigInfo, pattern: string): RegExp | null {
  try {
    return new RegExp(pattern.split("<rootDir>").join(absoluteRootDir(config)));
  } catch {
    return null;
  }
}

function testPathIgnores(config: JestConfigInfo): string[] {
  const configured = Object.prototype.hasOwnProperty.call(
    config.raw,
    "testPathIgnorePatterns",
  )
    ? config.testPathIgnorePatterns
    : JEST_DEFAULT_IGNORE;
  return [...configured, ...config.modulePathIgnorePatterns];
}

function testMatchGlob(config: JestConfigInfo, pattern: string): string {
  const root = rootDirPath(config);
  let glob = pattern.split("<rootDir>").join(root);
  glob = normalizeRelativePath(glob.replace(/^\/+/, ""));
  return glob;
}

function matchesTestMatch(
  config: JestConfigInfo,
  relativePath: string,
): boolean {
  const configured =
    config.testMatch.length > 0 ? config.testMatch : defaultTestMatch(config);
  const positive = configured.filter(
    (pattern) =>
      !pattern.startsWith("!") &&
      (pattern.startsWith("**/") ||
        pattern.startsWith("/") ||
        pattern.startsWith("<rootDir>")),
  );
  const negative = configured
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1))
    .filter(
      (pattern) =>
        pattern.startsWith("**/") ||
        pattern.startsWith("/") ||
        pattern.startsWith("<rootDir>"),
    );
  const normalized = normalizeRelativePath(relativePath);
  return (
    positive.some((pattern) =>
      matchesGlob(normalized, testMatchGlob(config, pattern)),
    ) &&
    !negative.some((pattern) =>
      matchesGlob(normalized, testMatchGlob(config, pattern)),
    )
  );
}

export function selectsTestFile(
  relativePath: string,
  config: JestConfigInfo,
): boolean {
  const normalized = normalizeRelativePath(relativePath);
  if (normalized.endsWith(".d.ts")) return false;
  if (!hasSelectionSetting(config)) return legacyDefaultTestFile(normalized);
  const extension = path.posix.extname(normalized).slice(1);
  if (!configuredModuleFileExtensions(config).includes(extension)) {
    return false;
  }
  const roots = selectionRoots(config);
  if (
    !roots.some(
      (root) =>
        root === "" || normalized === root || normalized.startsWith(`${root}/`),
    )
  ) {
    return false;
  }
  const absolute = absolutePath(config, normalized);
  for (const pattern of testPathIgnores(config)) {
    if (regexForJest(config, pattern)?.test(absolute) === true) return false;
  }
  if (config.testRegex.length > 0) {
    return config.testRegex.some(
      (pattern) => regexForJest(config, pattern)?.test(absolute) === true,
    );
  }
  return matchesTestMatch(config, normalized);
}

function expandRegexAlternations(
  pattern: string,
  setting = "testRegex",
): string[] {
  let open = -1;
  let depth = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "(") {
      if (pattern[index + 1] === "?") unsupported(setting);
      if (depth === 0) {
        open = index;
        break;
      }
    }
  }
  if (open === -1) return [pattern];
  depth = 0;
  let close = -1;
  const alternatives: number[] = [];
  for (let index = open; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
    if (char === "|" && depth === 1) alternatives.push(index);
  }
  if (close === -1) unsupported(setting);
  const body = pattern.slice(open + 1, close);
  const parts: string[] = [];
  let start = 0;
  for (const index of alternatives) {
    parts.push(body.slice(start, index - open - 1));
    start = index - open;
  }
  parts.push(body.slice(start));
  const optional = pattern[close + 1] === "?";
  if (optional) parts.push("");
  const prefix = pattern.slice(0, open);
  const suffix = pattern.slice(close + (optional ? 2 : 1));
  const expanded = parts.flatMap((part) =>
    expandRegexAlternations(part, setting).flatMap((expandedPart) =>
      expandRegexAlternations(suffix, setting).map(
        (expandedSuffix) => prefix + expandedPart + expandedSuffix,
      ),
    ),
  );
  if (expanded.length > 256) unsupported(setting);
  return expanded;
}

function expandWildcardDots(text: string): string[] {
  let variants = [""];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (char === "\\") {
      if (text[index + 1] !== ".") unsupported("testRegex");
      variants = variants.map((variant) => `${variant}.`);
      index += 1;
      continue;
    }
    if (/[\[\]{}+?|()]/.test(char)) unsupported("testRegex");
    if (char === "." && text[index + 1] !== "*") {
      if (variants.length * 2 > 256) unsupported("testRegex");
      variants = variants.flatMap((variant) => [`${variant}?`, `${variant}/`]);
      continue;
    }
    variants = variants.map((variant) => variant + char);
  }
  return variants;
}

function regexFragmentToGlob(text: string): string {
  const startsWithSlash = text.startsWith("/");
  if (startsWithSlash) text = text.slice(1);
  text = text.split(".*").join("**/*");
  text = text.replace(/\*\*\/\*\*\/\*/g, "**/*");
  if (startsWithSlash) return `**/${text}`;
  if (text.startsWith("**/")) return text;
  return `**/*${text}`;
}

function regexFragmentToGlobs(fragment: string): string[] {
  let text = fragment;
  if (!text.endsWith("$")) unsupported("testRegex");
  text = text.slice(0, -1);
  if (text.startsWith("^")) unsupported("testRegex");
  return expandWildcardDots(text).map(regexFragmentToGlob);
}

function expandSimpleCharacterClasses(pattern: string): string {
  return pattern.replace(/\[([^\]\\]+)\]/g, (match, body: string) =>
    /^[A-Za-z0-9]+$/.test(body) ? `(${body.split("").join("|")})` : match,
  );
}

export function testRegexGlobs(pattern: string): string[] {
  const prepared = expandSimpleCharacterClasses(
    pattern.replaceAll("[jt]sx?", "(jsx?|tsx?)"),
  )
    .replaceAll("jsx?", "(js|jsx)")
    .replaceAll("tsx?", "(ts|tsx)");
  return expandRegexAlternations(prepared).flatMap(regexFragmentToGlobs);
}

function intersectRoot(pattern: string, root: string): string | null {
  const normalized = normalizeRelativePath(pattern.replace(/^\/+/, ""));
  if (root === "") return normalized;
  if (normalized === root || normalized.startsWith(`${root}/`)) {
    return normalized;
  }
  if (normalized.startsWith("**/")) {
    const rest = normalized.slice(3);
    if (rest === root || rest.startsWith(`${root}/`)) {
      const remainder = rest.slice(root.length).replace(/^\/+/, "");
      return remainder === "" ? `${root}/**` : `${root}/${remainder}`;
    }
    return `${root}/${normalized}`;
  }
  return null;
}

function prefixRoots(
  patterns: readonly string[],
  roots: readonly string[],
): string[] {
  const out: string[] = [];
  for (const pattern of patterns) {
    for (const root of roots) {
      const intersected = intersectRoot(pattern, root);
      if (intersected !== null && !out.includes(intersected)) {
        out.push(intersected);
      }
    }
  }
  return out;
}

function regexDotsToGlob(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\\" && text[index + 1] === ".") {
      out += ".";
      index += 1;
    } else if (text[index] === ".") {
      out += "?";
    } else {
      out += text[index] ?? "";
    }
  }
  return out;
}

function validateIgnorePattern(pattern: string): void {
  const withoutRoot = pattern.replace(/^<rootDir>/, "");
  const withoutEscapedDots = withoutRoot.replace(/\\\./g, "");
  if (/[\\^*+?()[\]{}|]/.test(withoutEscapedDots)) {
    unsupported("testPathIgnorePatterns");
  }
}

function ignorePatternGlobsExpanded(
  config: JestConfigInfo,
  pattern: string,
): string[] {
  validateIgnorePattern(pattern);
  if (pattern === "/node_modules/") return [];
  const rootAnchored = pattern.startsWith("<rootDir>");
  const endAnchored = pattern.endsWith("$");
  let text = pattern;
  if (endAnchored) text = text.slice(0, -1);
  if (rootAnchored) text = text.slice("<rootDir>".length);
  text = regexDotsToGlob(text);
  const root = rootDirPath(config);
  if (rootAnchored) {
    let prefix = normalizeRelativePath(
      path.posix.join(root, text.replace(/^\/+/, "")),
    );
    if (prefix.startsWith("../") || prefix === "..") {
      unsupported("testPathIgnorePatterns");
    }
    if (text.endsWith("/")) {
      prefix = prefix.replace(/\/+$/, "");
      return [`${prefix}/**`];
    }
    return [prefix === "" ? "**" : `${prefix}*`, `${prefix}*/**`];
  }
  const leadingSlash = text.startsWith("/");
  const trailingSlash = text.endsWith("/");
  const bare = text.replace(/^\/+|\/+$/g, "");
  if (bare === "") return [];
  if (endAnchored) {
    return leadingSlash || bare.includes("/")
      ? [`**/${bare}`]
      : [`**/*${bare}`];
  }
  if (trailingSlash) {
    return [`**/${bare}/**`];
  }
  if (leadingSlash || bare.includes("/")) {
    return [`**/${bare}*`];
  }
  return [`**/*${bare}*`, `**/*${bare}*/**`];
}

function ignorePatternGlobs(config: JestConfigInfo, pattern: string): string[] {
  const expanded = expandRegexAlternations(pattern, "testPathIgnorePatterns");
  if (expanded.length > 256) unsupported("testPathIgnorePatterns");
  return [
    ...new Set(
      expanded.flatMap((part) => ignorePatternGlobsExpanded(config, part)),
    ),
  ];
}

function positivePatterns(config: JestConfigInfo): string[] {
  if (config.testRegex.length > 0) {
    return config.testRegex.flatMap((pattern) => testRegexGlobs(pattern));
  }
  const configured =
    config.testMatch.length > 0
      ? config.testMatch.filter(
          (pattern) =>
            !pattern.startsWith("!") &&
            (pattern.startsWith("**/") ||
              pattern.startsWith("/") ||
              pattern.startsWith("<rootDir>")),
        )
      : defaultTestMatch(config);
  return configured.map((pattern) => testMatchGlob(config, pattern));
}

export function translateTestSelection(
  config: JestConfigInfo,
): Omit<VitestSelection, "customized"> {
  const roots = selectionRoots(config);
  const include = prefixRoots(positivePatterns(config), roots);
  if (include.length === 0) unsupported("roots");
  const negatedTestMatchExclusions = config.testMatch
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1))
    .filter(
      (pattern) =>
        pattern.startsWith("**/") ||
        pattern.startsWith("/") ||
        pattern.startsWith("<rootDir>"),
    )
    .flatMap((pattern) => prefixRoots([testMatchGlob(config, pattern)], roots));
  const exclusions = [
    ...config.testPathIgnorePatterns,
    ...config.modulePathIgnorePatterns,
  ].flatMap((pattern) => ignorePatternGlobs(config, pattern));
  exclusions.push(...negatedTestMatchExclusions);
  const scriptExtensions = [
    "js",
    "mjs",
    "cjs",
    "jsx",
    "ts",
    "tsx",
    "mts",
    "cts",
  ];
  const allowedExtensions = configuredModuleFileExtensions(config);
  const extensionExclusions = scriptExtensions
    .filter((extension) => !allowedExtensions.includes(extension))
    .filter((extension) =>
      include.some(
        (pattern) =>
          matchesGlob(`x.test.${extension}`, pattern) ||
          matchesGlob(`__tests__/x.${extension}`, pattern),
      ),
    )
    .map((extension) => `**/*.${extension}`);
  const allExclusions = [...exclusions, ...extensionExclusions].filter(
    (pattern) => !VITEST_DEFAULT_EXCLUDE.includes(pattern),
  );
  return {
    include,
    exclude: [...new Set(allExclusions)].sort(),
    writesExclude: allExclusions.length > 0,
  };
}

function vitestMatches(
  relativePath: string,
  selection: Pick<VitestSelection, "include" | "exclude">,
): boolean {
  const normalized = normalizeRelativePath(relativePath);
  return (
    selection.include.some((pattern) =>
      picomatch(pattern, { dot: true })(normalized),
    ) &&
    ![...VITEST_DEFAULT_EXCLUDE, ...selection.exclude].some((pattern) =>
      picomatch(pattern, { dot: true })(normalized),
    )
  );
}

function inventedCandidatePaths(
  files: readonly string[],
  tests: readonly string[],
  roots: readonly string[],
): string[] {
  const out = new Set<string>(files);
  const names = tests.map((test) => path.posix.basename(test));
  const directories = ["build", "dist", "lib", "out", "coverage", "src/dist"];
  const extensions = [".ts", ".js", ".tsx", ".mjs", ".cjs", ".mts"];
  for (const name of names) {
    const stem = name.replace(/\.[^.]+$/, "");
    const dotVariantStem = stem.replace(/\./g, "x");
    out.add(`dot-variants/${dotVariantStem}${path.posix.extname(name)}`);
    out.add(`${dotVariantStem}/${name}`);
    out.add(`[id]/${name}`);
    out.add(`bracket-[id]/${name}`);
    for (const extension of extensions) {
      for (const directory of directories) {
        out.add(`${directory}/${stem}${extension}`);
      }
      for (const root of roots) {
        if (root !== "") out.add(`${root}/${stem}${extension}`);
        const parent = path.posix.dirname(root);
        if (root !== "") {
          const beside =
            parent === "." || parent === ""
              ? `${path.posix.basename(root)}-beside/${stem}${extension}`
              : `${parent}/${path.posix.basename(root)}-beside/${stem}${extension}`;
          out.add(beside);
        }
      }
    }
  }
  return [...out];
}

export function assertExactTestSelection(
  config: JestConfigInfo,
  files: readonly string[],
): void {
  if (!hasSelectionSetting(config)) return;
  const selection = translateTestSelection(config);
  const tests = files.filter((file) => selectsTestFile(file, config));
  const candidates = inventedCandidatePaths(
    files,
    tests,
    selectionRoots(config),
  );
  for (const candidate of candidates) {
    if (
      selectsTestFile(candidate, config) !== vitestMatches(candidate, selection)
    ) {
      unsupported(
        config.testRegex.length > 0
          ? "testRegex"
          : config.testMatch.length > 0
            ? "testMatch"
            : "testPathIgnorePatterns",
      );
    }
  }
}
