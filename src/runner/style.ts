import { realpathSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { Exec, Plan, RunEnv } from "../contracts/index.js";
import { ESLINT_JEST_RULE_REGISTRY } from "../engine/index.js";
import { sanitizePublicText } from "../security/index.js";

import { insideRepo } from "./paths.js";

const STYLE_TIMEOUT_MS = 120_000;
const CHUNK_SIZE = 50;

function posix(file: string): string {
  return file.replace(/\\/g, "/");
}

function unique(files: readonly string[]): string[] {
  return [...new Set(files)].sort();
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    out.push(values.slice(index, index + size));
  }
  return out;
}

async function pathExists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

interface PackageBin {
  readonly packageRoot: string;
  readonly bin: string;
}

async function packageBin(
  directory: string,
  pkgName: string,
  binName = pkgName,
): Promise<PackageBin> {
  const packageRoot = path.join(directory, "node_modules", pkgName);
  const pkg = asRecord(
    JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")),
  );
  const bin = pkg.bin;
  const rel =
    typeof bin === "string"
      ? bin
      : typeof bin === "object" && bin !== null
        ? (bin as Record<string, unknown>)[binName]
        : undefined;
  if (typeof rel !== "string") throw new Error(`${pkgName} has no bin`);
  const resolved = path.resolve(packageRoot, rel);
  const inside = path.relative(packageRoot, resolved);
  if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside)) {
    throw new Error(`${pkgName} bin escapes its package`);
  }
  await access(resolved);
  return { packageRoot, bin: resolved };
}

async function hoistedPackageBin(
  repoRoot: string,
  pkgName: string,
  binName = pkgName,
): Promise<PackageBin> {
  let directory = path.resolve(repoRoot);
  for (;;) {
    try {
      return await packageBin(directory, pkgName, binName);
    } catch {
      // Try the parent workspace root next.
    }
    if (await pathExists(path.join(directory, ".git"))) break;
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error(`${pkgName} bin was not found from ${repoRoot}`);
}

interface Tooling {
  readonly prettierBin: string | null;
  readonly biomeBin: string | null;
  readonly biomeActive: boolean;
  readonly eslintBin: string | null;
  readonly eslintPackageRoot: string | null;
  readonly eslintLintGenerated: ReadonlySet<string>;
}

async function repoPackage(repoRoot: string): Promise<Record<string, unknown>> {
  try {
    return asRecord(
      JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8")),
    );
  } catch {
    return {};
  }
}

function hasDependency(pkg: Record<string, unknown>, name: string): boolean {
  return (
    Object.hasOwn(asRecord(pkg.dependencies), name) ||
    Object.hasOwn(asRecord(pkg.devDependencies), name)
  );
}

const PRETTIER_CONFIG_FILES = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.json5",
  ".prettierrc.yaml",
  ".prettierrc.yml",
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.ts",
  ".prettierrc.cts",
  ".prettierrc.mts",
  ".prettierrc.toml",
  "prettier.config.js",
  "prettier.config.cjs",
  "prettier.config.mjs",
  "prettier.config.ts",
  "prettier.config.cts",
  "prettier.config.mts",
];

export async function hasPrettierConfig(repoRoot: string): Promise<boolean> {
  if (Object.hasOwn(await repoPackage(repoRoot), "prettier")) return true;
  for (const file of PRETTIER_CONFIG_FILES) {
    if (await pathExists(path.join(repoRoot, file))) return true;
  }
  return false;
}

const GENERATED_STYLE_FILES = ["vitest.config.mjs", "vitest.mocks.mjs"];
const ROOT_FLAT_ESLINT_CONFIG_PATTERN = /^eslint\.config\.(?:js|mjs|cjs)$/;

function shellTokens(script: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  const push = (): void => {
    if (current !== "") {
      tokens.push(current);
      current = "";
    }
  };
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index] ?? "";
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      push();
      continue;
    }
    const two = script.slice(index, index + 2);
    if (two === "&&" || two === "||") {
      push();
      tokens.push(two);
      index += 1;
      continue;
    }
    if (char === ";" || char === "|") {
      push();
      tokens.push(char);
      continue;
    }
    current += char;
  }
  push();
  return tokens;
}

function eslintInvocations(script: string): string[][] {
  const tokens = shellTokens(script);
  const operators = new Set(["&&", "||", ";", "|"]);
  const invocations: string[][] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (!/(?:^|\/)eslint(?:\.cmd)?$/.test(token)) continue;
    const args: string[] = [];
    for (let argIndex = index + 1; argIndex < tokens.length; argIndex += 1) {
      const arg = tokens[argIndex] ?? "";
      if (operators.has(arg)) break;
      args.push(arg);
    }
    invocations.push(args);
  }
  return invocations;
}

function eslintInvocationCoversFile(
  args: readonly string[],
  extension: string,
  eslintMajor: number,
  eslint8ConfigIncludesMjs: boolean,
): boolean {
  const extensions: string[] = [];
  const positional: string[] = [];
  const optionsWithValues = new Set([
    "--format",
    "-f",
    "--output-file",
    "-o",
    "--config",
    "-c",
    "--parser",
    "--plugin",
    "--resolve-plugins-relative-to",
    "--rulesdir",
    "--fix-type",
  ]);
  for (let argIndex = 0; argIndex < args.length; argIndex += 1) {
    const token = args[argIndex] ?? "";
    if (token === "--ext") {
      const value = args[argIndex + 1];
      if (value !== undefined) extensions.push(value);
      argIndex += 1;
      continue;
    }
    if (token.startsWith("--ext=")) {
      extensions.push(token.slice("--ext=".length));
      continue;
    }
    if (optionsWithValues.has(token)) {
      argIndex += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    positional.push(token);
  }
  const targetsAll = positional.length === 0 || positional.includes(".");
  if (!targetsAll) return false;
  if (eslintMajor !== 8) return true;
  if (extensions.length === 0) {
    return extension === ".mjs" && eslint8ConfigIncludesMjs;
  }
  const listed = extensions.flatMap((value) =>
    value.split(",").map((entry) => {
      const trimmed = entry.trim();
      return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
    }),
  );
  return listed.includes(extension);
}

export function eslintLintsGeneratedFile(
  pkg: Record<string, unknown>,
  eslintMajor: number,
  file: string,
  eslint8ConfigIncludesMjs = false,
): boolean {
  const extension = path.extname(file);
  const scripts = asRecord(pkg.scripts);
  return Object.values(scripts).some((script) => {
    if (typeof script !== "string") return false;
    return eslintInvocations(script).some((args) =>
      eslintInvocationCoversFile(
        args,
        extension,
        eslintMajor,
        eslint8ConfigIncludesMjs,
      ),
    );
  });
}

async function eslint8ConfigIncludesMjs(
  repoRoot: string,
  pkg: Record<string, unknown>,
): Promise<boolean> {
  if (JSON.stringify(pkg.eslintConfig ?? {}).includes(".mjs")) return true;
  let names: string[] = [];
  try {
    names = await readdir(repoRoot);
  } catch {
    return false;
  }
  for (const name of names.filter((entry) => entry.startsWith(".eslintrc"))) {
    try {
      const text = await readFile(path.join(repoRoot, name), "utf8");
      if (text.includes(".mjs")) return true;
    } catch {
      // An unreadable config is not evidence that .mjs is covered.
    }
  }
  return false;
}

async function eslintMajorVersion(packageRoot: string): Promise<number> {
  try {
    const pkg = asRecord(
      JSON.parse(
        await readFile(path.join(packageRoot, "package.json"), "utf8"),
      ),
    );
    const version = typeof pkg.version === "string" ? pkg.version : "";
    const major = Number(version.split(".", 1)[0]);
    return Number.isSafeInteger(major) ? major : 0;
  } catch {
    return 0;
  }
}

const BIOME_CONFIG_FILES = ["biome.json", "biome.jsonc"] as const;

function stripJsoncComments(text: string): string {
  let out = "";
  let quote: string | null = null;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    const next = text[index + 1] ?? "";
    if (escaped) {
      out += char;
      escaped = false;
      continue;
    }
    if (quote !== null) {
      out += char;
      if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      out += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < text.length && text.slice(index, index + 2) !== "*/")
        index += 1;
      index += 1;
      continue;
    }
    out += char;
  }
  return out;
}

function biomeFormatterEnabled(configText: string): boolean {
  try {
    const parsed = asRecord(
      JSON.parse(stripJsoncComments(configText).replace(/,\s*([}\]])/g, "$1")),
    );
    return asRecord(parsed.formatter).enabled !== false;
  } catch {
    return true;
  }
}

async function nearestBiomeConfig(
  repoRoot: string,
  gitRoot: string,
): Promise<string | null> {
  let directory = path.resolve(repoRoot);
  const stop = path.resolve(gitRoot);
  for (;;) {
    for (const name of BIOME_CONFIG_FILES) {
      const file = path.join(directory, name);
      if (await pathExists(file)) return file;
    }
    if (directory === stop) return null;
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

async function biomeBinFromAncestors(repoRoot: string): Promise<string | null> {
  try {
    return (await hoistedPackageBin(repoRoot, "@biomejs/biome", "biome")).bin;
  } catch {
    return null;
  }
}

async function detectTooling(
  repoRoot: string,
  gitRoot = repoRoot,
): Promise<Tooling> {
  const pkg = await repoPackage(repoRoot);
  const resolveBin = async (name: string): Promise<PackageBin | null> => {
    if (!hasDependency(pkg, name)) return null;
    try {
      return await hoistedPackageBin(repoRoot, name);
    } catch {
      return null;
    }
  };
  const eslint = await resolveBin("eslint");
  const prettier = await resolveBin("prettier");
  const eslintBin = eslint?.bin ?? null;
  const eslintMajor =
    eslint === null ? 0 : await eslintMajorVersion(eslint.packageRoot);
  const eslint8ConfigIncludesMjsCache =
    eslintMajor === 8 && (await eslint8ConfigIncludesMjs(repoRoot, pkg));
  const biomeConfig = await nearestBiomeConfig(repoRoot, gitRoot);
  const biomeBin = await biomeBinFromAncestors(repoRoot);
  const biomeActive =
    biomeConfig !== null &&
    biomeBin !== null &&
    biomeFormatterEnabled(await readFile(biomeConfig, "utf8"));
  return {
    prettierBin: prettier?.bin ?? null,
    biomeBin,
    biomeActive,
    eslintBin,
    eslintPackageRoot: eslint?.packageRoot ?? null,
    eslintLintGenerated: new Set(
      GENERATED_STYLE_FILES.filter((file) =>
        eslintLintsGeneratedFile(
          pkg,
          eslintMajor,
          file,
          eslintMajor === 8 && eslint8ConfigIncludesMjsCache,
        ),
      ),
    ),
  };
}

async function runTool(input: {
  repoRoot: string;
  exec: Exec;
  env: RunEnv;
  bin: string;
  args: readonly string[];
}) {
  return input.exec.run({
    argv: [process.execPath, input.bin, ...input.args],
    cwd: input.repoRoot,
    env: { ...input.env.env, CI: "true" },
    timeoutMs: STYLE_TIMEOUT_MS,
  });
}

async function prettierWriteFiles(input: {
  repoRoot: string;
  exec: Exec;
  env: RunEnv;
  bin: string;
  files: readonly string[];
}): Promise<void> {
  for (const chunk of chunks(input.files, CHUNK_SIZE)) {
    if (chunk.length > 0) {
      await runTool({
        repoRoot: input.repoRoot,
        exec: input.exec,
        env: input.env,
        bin: input.bin,
        args: ["--write", "--end-of-line", "auto", ...chunk],
      });
    }
  }
}

export async function formatWithInstalledPrettier(input: {
  repoRoot: string;
  exec: Exec;
  env: RunEnv;
  files: readonly string[];
}): Promise<boolean> {
  const tooling = await detectTooling(input.repoRoot);
  if (tooling.prettierBin === null) return false;
  await prettierWriteFiles({ ...input, bin: tooling.prettierBin });
  return true;
}

function pathFromGitRoot(
  repoRoot: string,
  gitRoot: string,
  file: string,
): string {
  const prefix = posix(
    path.relative(path.resolve(gitRoot), path.resolve(repoRoot)),
  );
  return prefix === "" ? file : posix(path.join(prefix, file));
}

async function biomeWriteFiles(input: {
  repoRoot: string;
  gitRoot: string;
  exec: Exec;
  env: RunEnv;
  bin: string;
  files: readonly string[];
}): Promise<void> {
  for (const chunk of chunks(input.files, CHUNK_SIZE)) {
    if (chunk.length === 0) continue;
    await runTool({
      repoRoot: input.gitRoot,
      exec: input.exec,
      env: input.env,
      bin: input.bin,
      args: [
        "format",
        "--write",
        "--no-errors-on-unmatched",
        ...chunk.map((file) =>
          pathFromGitRoot(input.repoRoot, input.gitRoot, file),
        ),
      ],
    });
  }
}

async function biomeUnclean(input: {
  repoRoot: string;
  gitRoot: string;
  exec: Exec;
  env: RunEnv;
  bin: string;
  files: readonly string[];
}): Promise<Set<string>> {
  const out = new Set<string>();
  const inspect = async (files: readonly string[]): Promise<void> => {
    if (files.length === 0) return;
    const result = await runTool({
      repoRoot: input.gitRoot,
      exec: input.exec,
      env: input.env,
      bin: input.bin,
      args: [
        "format",
        "--no-errors-on-unmatched",
        ...files.map((file) =>
          pathFromGitRoot(input.repoRoot, input.gitRoot, file),
        ),
      ],
    });
    if (result.code === 0 && !result.timedOut) return;
    if (files.length === 1) {
      out.add(files[0] ?? "");
      return;
    }
    const middle = Math.ceil(files.length / 2);
    await inspect(files.slice(0, middle));
    await inspect(files.slice(middle));
  };
  for (const chunk of chunks(input.files, CHUNK_SIZE)) await inspect(chunk);
  out.delete("");
  return out;
}

async function prettierDifferent(input: {
  repoRoot: string;
  exec: Exec;
  env: RunEnv;
  bin: string;
  files: readonly string[];
}): Promise<Set<string>> {
  const out = new Set<string>();
  const inspect = async (files: readonly string[]): Promise<void> => {
    if (files.length === 0) return;
    const result = await runTool({
      repoRoot: input.repoRoot,
      exec: input.exec,
      env: input.env,
      bin: input.bin,
      args: ["--list-different", "--end-of-line", "auto", ...files],
    });
    if (result.code === 0 && !result.timedOut) return;
    if (result.code === 1 && !result.timedOut) {
      for (const line of result.stdout.split(/\r?\n/)) {
        const file = posix(line.trim());
        if (file !== "") out.add(file);
      }
      return;
    }
    if (result.code !== 2 || files.length === 1) {
      for (const file of files) out.add(file);
      return;
    }
    const middle = Math.ceil(files.length / 2);
    await inspect(files.slice(0, middle));
    await inspect(files.slice(middle));
  };
  for (const chunk of chunks(input.files, CHUNK_SIZE)) await inspect(chunk);
  return out;
}

type LintCounts = Map<string, Map<string, number>>;

function mergeLintCounts(
  target: LintCounts,
  repoRoot: string,
  requested: ReadonlySet<string>,
  value: unknown,
): boolean {
  if (!Array.isArray(value)) return false;
  let rootReal: string;
  try {
    rootReal = realpathSync(repoRoot);
  } catch {
    return false;
  }
  const seen = new Set<string>();
  for (const rowValue of value) {
    const row = asRecord(rowValue);
    if (typeof row.filePath !== "string" || !Array.isArray(row.messages))
      return false;
    let fileReal: string;
    try {
      fileReal = realpathSync(row.filePath);
    } catch {
      return false;
    }
    const file = posix(path.relative(rootReal, fileReal));
    if (
      file === "" ||
      file.startsWith("..") ||
      path.isAbsolute(file) ||
      !requested.has(file)
    )
      return false;
    seen.add(file);
    const counts = target.get(file) ?? new Map<string, number>();
    for (const messageValue of row.messages) {
      const message = asRecord(messageValue);
      if (message.severity !== 2) continue;
      const rule =
        typeof message.ruleId === "string" && message.ruleId !== ""
          ? message.ruleId
          : "fatal";
      counts.set(rule, (counts.get(rule) ?? 0) + 1);
    }
    target.set(file, counts);
  }
  for (const file of requested) if (!seen.has(file)) return false;
  return true;
}

async function eslintCounts(input: {
  repoRoot: string;
  exec: Exec;
  env: RunEnv;
  bin: string;
  files: readonly string[];
}): Promise<{ crashed: boolean; counts: LintCounts }> {
  const counts: LintCounts = new Map();
  let crashed = false;
  const temp = await mkdtemp(path.join(tmpdir(), "parallel-blitz-style-"));
  try {
    for (const [index, chunk] of chunks(input.files, CHUNK_SIZE).entries()) {
      if (chunk.length === 0) continue;
      const outputFile = path.join(temp, `eslint-${String(index)}.json`);
      const result = await runTool({
        repoRoot: input.repoRoot,
        exec: input.exec,
        env: input.env,
        bin: input.bin,
        args: ["--format", "json", "--output-file", outputFile, ...chunk],
      });
      if (
        result.timedOut ||
        result.code === 2 ||
        !(await pathExists(outputFile))
      ) {
        crashed = true;
        continue;
      }
      try {
        const valid = mergeLintCounts(
          counts,
          input.repoRoot,
          new Set(chunk),
          JSON.parse(await readFile(outputFile, "utf8")),
        );
        if (!valid) crashed = true;
      } catch {
        crashed = true;
      }
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return { crashed, counts };
}

export interface StyleBaseline {
  readonly prettierActive: boolean;
  readonly prettierClean: ReadonlyMap<string, boolean>;
  readonly biomeActive: boolean;
  readonly biomeClean: ReadonlyMap<string, boolean>;
  readonly eslintActive: boolean;
  readonly eslintCounts: LintCounts;
  readonly eslintLintGenerated: ReadonlySet<string>;
}

async function existingOnly(
  repoRoot: string,
  files: readonly string[],
): Promise<string[]> {
  const rows = await Promise.all(
    files.map(async (file) =>
      (await pathExists(insideRepo(repoRoot, file))) ? file : null,
    ),
  );
  return rows.filter((file): file is string => file !== null);
}

export async function captureStyle(
  repoRoot: string,
  plan: Plan,
  exec: Exec,
  env: RunEnv,
  gitRoot = repoRoot,
): Promise<StyleBaseline> {
  const tooling = await detectTooling(repoRoot, gitRoot);
  const files = await existingOnly(
    repoRoot,
    unique([
      ...plan.editable.tests,
      ...plan.editable.setup,
      ...plan.editable.config,
      "package.json",
      // Workflows rewritten by the CI workflow migration need a
      // baseline too: one the repo's Prettier never formatted must not be
      // reformatted (or flagged) for a single-line rewrite.
      ...plan.editable.meta.filter(
        (file) =>
          file.startsWith(".github/") ||
          ROOT_FLAT_ESLINT_CONFIG_PATTERN.test(file),
      ),
    ]),
  );
  const prettierClean = new Map<string, boolean>();
  if (tooling.prettierBin !== null) {
    const different = await prettierDifferent({
      repoRoot,
      exec,
      env,
      bin: tooling.prettierBin,
      files,
    });
    for (const file of files) prettierClean.set(file, !different.has(file));
    if (!(await hasPrettierConfig(repoRoot))) {
      for (const file of files) {
        if (ROOT_FLAT_ESLINT_CONFIG_PATTERN.test(file))
          prettierClean.set(file, false);
      }
    }
  }

  const biomeClean = new Map<string, boolean>();
  if (tooling.biomeActive && tooling.biomeBin !== null) {
    const unclean = await biomeUnclean({
      repoRoot,
      gitRoot,
      exec,
      env,
      bin: tooling.biomeBin,
      files,
    });
    for (const file of files) biomeClean.set(file, !unclean.has(file));
  }

  const lintFiles = files.filter(
    (file) =>
      plan.editable.tests.includes(file) || plan.editable.setup.includes(file),
  );
  let eslintActive = tooling.eslintBin !== null;
  let lintCounts: LintCounts = new Map();
  if (tooling.eslintBin !== null && lintFiles.length > 0) {
    const result = await eslintCounts({
      repoRoot,
      exec,
      env,
      bin: tooling.eslintBin,
      files: lintFiles,
    });
    if (result.crashed) eslintActive = false;
    else lintCounts = result.counts;
  }
  return {
    prettierActive: tooling.prettierBin !== null,
    prettierClean,
    biomeActive: tooling.biomeActive,
    biomeClean,
    eslintActive,
    eslintCounts: lintCounts,
    eslintLintGenerated: tooling.eslintLintGenerated,
  };
}

function ruleCounts(counts: LintCounts, file: string): Map<string, number> {
  return counts.get(file) ?? new Map<string, number>();
}

function jestRuleForVitestRule(rule: string): string {
  const vitestRule = rule.slice("vitest/".length);
  for (const [jestRule, mapped] of Object.entries(
    ESLINT_JEST_RULE_REGISTRY.renames,
  )) {
    if (mapped === vitestRule) return jestRule;
  }
  return vitestRule;
}

export interface LintErrorIncrease {
  readonly rule: string;
  readonly count: number;
  readonly baseline: number;
}

export function lintErrorIncreases(
  beforeCounts: ReadonlyMap<string, number>,
  afterCounts: ReadonlyMap<string, number>,
): LintErrorIncrease[] {
  const rows: LintErrorIncrease[] = [];
  for (const [rule, count] of afterCounts) {
    const baselineRule = rule.startsWith("vitest/")
      ? `jest/${jestRuleForVitestRule(rule)}`
      : rule;
    const baseline = beforeCounts.get(baselineRule) ?? 0;
    if (count > baseline) rows.push({ rule, count, baseline });
  }
  return rows;
}

export function isLockfileOrSnapshot(file: string): boolean {
  return (
    file.endsWith(".snap") ||
    [
      "package-lock.json",
      "npm-shrinkwrap.json",
      "pnpm-lock.yaml",
      "yarn.lock",
    ].includes(file)
  );
}

interface EslintConstructor {
  new (options: {
    cwd: string;
    fix: (message: { ruleId: string | null }) => boolean;
  }): {
    lintFiles(files: string[]): Promise<unknown>;
  };
  outputFixes(results: unknown): Promise<void>;
}

async function eslintFixRules(input: {
  readonly packageRoot: string;
  readonly repoRoot: string;
  readonly file: string;
  readonly rules: ReadonlySet<string>;
}): Promise<void> {
  const imported: unknown = await import(
    pathToFileURL(path.join(input.packageRoot, "lib", "api.js")).href
  );
  const api = imported as {
    ESLint?: EslintConstructor;
    default?: { ESLint?: EslintConstructor };
  };
  const Eslint = api.ESLint ?? api.default?.ESLint;
  if (Eslint === undefined) throw new Error("ESLint API is unavailable");
  const eslint = new Eslint({
    cwd: input.repoRoot,
    fix: (message) =>
      typeof message.ruleId === "string" && input.rules.has(message.ruleId),
  });
  const results = await eslint.lintFiles([input.file]);
  await Eslint.outputFixes(results);
}

export async function applyStyle(input: {
  readonly repoRoot: string;
  readonly gitRoot?: string;
  readonly plan: Plan;
  readonly exec: Exec;
  readonly env: RunEnv;
  readonly baseline: StyleBaseline;
  readonly changedFiles: readonly string[];
  readonly stopped: readonly { file: string; reason: string }[];
  readonly secretValues: readonly string[];
}): Promise<{
  readonly byteChanged: boolean;
  readonly stopped: { file: string; reason: string }[];
}> {
  const gitRoot = input.gitRoot ?? input.repoRoot;
  const tooling = await detectTooling(input.repoRoot, gitRoot);
  const stoppedFiles = new Set(input.stopped.map((row) => row.file));
  const editable = new Set([
    ...input.plan.editable.tests,
    ...input.plan.editable.setup,
    ...input.plan.editable.config,
    ...input.plan.editable.meta,
    "package.json",
    "vitest.config.mjs",
    "vitest.mocks.mjs",
  ]);
  const changed = unique(input.changedFiles.map(posix)).filter(
    (file) =>
      editable.has(file) &&
      !isLockfileOrSnapshot(file) &&
      !stoppedFiles.has(file),
  );
  const before = new Map<string, Buffer>();
  for (const file of changed) {
    try {
      before.set(file, await readFile(insideRepo(input.repoRoot, file)));
    } catch {
      // absent generated file
    }
  }
  const existingChanged = changed.filter((file) => before.has(file));

  if (input.baseline.prettierActive && tooling.prettierBin !== null) {
    const generated = ["vitest.config.mjs", "vitest.mocks.mjs"].filter((file) =>
      existingChanged.includes(file),
    );
    const selected = unique([
      ...existingChanged.filter(
        (file) => input.baseline.prettierClean.get(file) !== false,
      ),
      ...generated,
    ]);
    await prettierWriteFiles({
      repoRoot: input.repoRoot,
      exec: input.exec,
      env: input.env,
      bin: tooling.prettierBin,
      files: selected,
    });
  }

  if (input.baseline.biomeActive && tooling.biomeBin !== null) {
    const generated = ["vitest.config.mjs", "vitest.mocks.mjs"].filter((file) =>
      existingChanged.includes(file),
    );
    const selected = unique([
      ...existingChanged.filter(
        (file) => input.baseline.biomeClean.get(file) !== false,
      ),
      ...generated,
    ]);
    await biomeWriteFiles({
      repoRoot: input.repoRoot,
      gitRoot,
      exec: input.exec,
      env: input.env,
      bin: tooling.biomeBin,
      files: selected,
    });
  }

  const lintTarget = (file: string): boolean =>
    input.plan.editable.tests.includes(file) ||
    input.plan.editable.setup.includes(file) ||
    (GENERATED_STYLE_FILES.includes(file) &&
      input.baseline.eslintLintGenerated.has(file));
  const lintTargets = existingChanged.filter(lintTarget);
  const additions = new Map<string, string[]>();
  const add = (file: string, reason: string): void => {
    if (stoppedFiles.has(file)) return;
    const reasons = additions.get(file) ?? [];
    if (!reasons.includes(reason)) additions.set(file, [...reasons, reason]);
  };

  if (
    input.baseline.eslintActive &&
    tooling.eslintBin !== null &&
    lintTargets.length > 0
  ) {
    const after = await eslintCounts({
      repoRoot: input.repoRoot,
      exec: input.exec,
      env: input.env,
      bin: tooling.eslintBin,
      files: lintTargets,
    });
    if (after.crashed) {
      add("package.json", "introduces lint errors: fatal (+1)");
    } else {
      const finalCounts: LintCounts = new Map();
      for (const [file, counts] of after.counts) {
        finalCounts.set(file, new Map(counts));
      }
      if (tooling.eslintPackageRoot !== null) {
        for (const file of lintTargets) {
          for (let pass = 0; pass < 5; pass += 1) {
            const increases = lintErrorIncreases(
              ruleCounts(input.baseline.eslintCounts, file),
              ruleCounts(finalCounts, file),
            );
            const rules = new Set(increases.map((increase) => increase.rule));
            if (rules.size === 0) break;
            const filePath = insideRepo(input.repoRoot, file);
            let beforePass: Buffer | null = null;
            try {
              beforePass = await readFile(filePath);
            } catch {
              break;
            }
            try {
              await eslintFixRules({
                packageRoot: tooling.eslintPackageRoot,
                repoRoot: input.repoRoot,
                file,
                rules,
              });
            } catch {
              break;
            }
            const fixed = await eslintCounts({
              repoRoot: input.repoRoot,
              exec: input.exec,
              env: input.env,
              bin: tooling.eslintBin,
              files: [file],
            });
            if (fixed.crashed) break;
            finalCounts.delete(file);
            const counts = fixed.counts.get(file);
            if (counts !== undefined) finalCounts.set(file, counts);
            try {
              if (beforePass.equals(await readFile(filePath))) break;
            } catch {
              break;
            }
          }
        }
      }
      for (const file of lintTargets) {
        const beforeCounts = ruleCounts(input.baseline.eslintCounts, file);
        for (const increase of lintErrorIncreases(
          beforeCounts,
          ruleCounts(finalCounts, file),
        )) {
          add(
            file,
            `introduces lint errors: ${increase.rule} (+${String(increase.count - increase.baseline)})`,
          );
        }
      }
    }
  }

  if (
    input.baseline.prettierActive &&
    tooling.prettierBin !== null &&
    existingChanged.length > 0
  ) {
    const different = await prettierDifferent({
      repoRoot: input.repoRoot,
      exec: input.exec,
      env: input.env,
      bin: tooling.prettierBin,
      files: existingChanged,
    });
    for (const file of different) {
      if (input.baseline.prettierClean.get(file) !== false) {
        add(file, "is not formatted by the repository's Prettier");
      }
    }
  }

  let byteChanged = false;
  for (const file of existingChanged) {
    const prior = before.get(file);
    if (prior === undefined) continue;
    try {
      if (!prior.equals(await readFile(insideRepo(input.repoRoot, file))))
        byteChanged = true;
    } catch {
      byteChanged = true;
    }
  }

  return {
    byteChanged,
    stopped: [...additions.entries()].map(([file, reasons]) => ({
      file,
      reason: sanitizePublicText(reasons.join("; "), {
        secretValues: input.secretValues,
        maxLength: 240,
      }),
    })),
  };
}
