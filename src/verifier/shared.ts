import { existsSync } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  Exec,
  RunEnv,
  TestStatus,
  TypeDiagnostic,
} from "../contracts/index.js";

export const RUN_TIMEOUT_MS = 15 * 60 * 1000;
export const TYPECHECK_TIMEOUT_MS = 5 * 60 * 1000;

export interface RawRun {
  readonly json: unknown;
  readonly runtimeMs: number;
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly reportError: "missing" | "unreadable" | "invalid-json" | null;
}

const READ_ONLY_GIT_PINS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgSign=false",
  "-c",
  "tag.gpgSign=false",
  "-c",
  "log.showSignature=false",
  "-c",
  "merge.verifySignatures=false",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "submodule.recurse=false",
  "-c",
  "gc.auto=0",
  "-c",
  "maintenance.auto=false",
  "-c",
  "diff.external=",
] as const;

const BLOCKED_GIT_ENV_EXACT = new Set([
  "GIT_DIR",
  "GIT_COMMON_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_ALLOW_PROTOCOL",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_EXTERNAL_DIFF",
  "GIT_PAGER",
  "PAGER",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
]);

const BLOCKED_GIT_ENV_PREFIXES = ["GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_"];

function isBlockedGitEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    BLOCKED_GIT_ENV_EXACT.has(upper) ||
    BLOCKED_GIT_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
  );
}

/** Arguments for verifier-owned read-only Git invocations, with no safe.directory override. */
export function readOnlyGitArgs(args: readonly string[]): readonly string[] {
  return [...READ_ONLY_GIT_PINS, ...args];
}

/** Non-interactive environment for verifier-owned read-only Git invocations. */
export function readOnlyGitEnv(env: RunEnv): RunEnv {
  const scrubbed: Record<string, string> = {};
  for (const [name, value] of Object.entries(env.env)) {
    if (!isBlockedGitEnvName(name)) scrubbed[name] = value;
  }
  scrubbed.GIT_OPTIONAL_LOCKS = "0";
  scrubbed.GIT_TERMINAL_PROMPT = "0";
  return { env: scrubbed };
}

export function exitStructure(code: number | null, timedOut: boolean): string {
  return timedOut ? "timeout" : `exit ${String(code)}`;
}

export function runnerFailureStructure(run: RawRun): string {
  if (run.json !== undefined) return exitStructure(run.code, run.timedOut);
  const report =
    run.reportError === "invalid-json"
      ? "; invalid JSON report"
      : run.reportError === "unreadable"
        ? "; unreadable JSON report"
        : "; missing JSON report";
  return `${exitStructure(run.code, run.timedOut)}${report}`;
}

export function posixPath(input: string): string {
  return input.replaceAll("\\", "/");
}

function isWindowsAbsolute(input: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(input) || input.startsWith("\\\\");
}

/** Canonicalize a path that is already expected to be repository-relative. */
export function normalizeRepoPath(input: string): string {
  if (input.length === 0) throw new Error("repository path is empty");
  const posix = posixPath(input);
  if (posix.startsWith("/") || isWindowsAbsolute(input)) {
    throw new Error(`path is not repository-relative: ${input}`);
  }
  let normalized = path.posix.normalize(posix);
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  if (
    normalized.length === 0 ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    throw new Error(`path escapes the repository: ${input}`);
  }
  return normalized;
}

/** Convert an absolute or cwd-relative runner path to a repo-relative POSIX path. */
export function repoRelativePath(repoRoot: string, reported: string): string {
  const root = path.resolve(repoRoot);
  const absolute =
    path.isAbsolute(reported) || isWindowsAbsolute(reported)
      ? path.resolve(reported)
      : path.resolve(root, reported);
  const relative = path.relative(root, absolute);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    relative.startsWith("../") ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`runner reported path outside repository: ${reported}`);
  }
  return normalizeRepoPath(relative);
}

export function mapStatus(status: unknown): TestStatus {
  if (status === "passed" || status === "failed" || status === "todo") {
    return status;
  }
  if (status === "pending" || status === "skipped") return "skipped";
  throw new Error(`unsupported runner test status: ${String(status)}`);
}

function isWhitespace(value: string): boolean {
  return /\s/u.test(value);
}

function isTitleQuoteStart(title: string, index: number): boolean {
  if (index === 0) return true;
  return !/[\w$]/u.test(title[index - 1] ?? "");
}

const TEST_FRAMEWORK_WORD = /(?<![\w$.@-])(?:jest|vitest)(?![\w$.@-])/gi;

export function canonicalizeTestFrameworkWords(title: string): string {
  return title.replace(TEST_FRAMEWORK_WORD, "jest");
}

export function canonicalizeTitle(title: string): string {
  title = title.replace(
    /(?:\r?\n[ \t]+at(?:(?! \{\r?\n)[^\r\n])*)+(?: \{\r?\n(?:[ \t]+[^\r\n]*\r?\n)*\})?/g,
    "",
  );
  let out = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let index = 0;
  while (index < title.length) {
    const char = title[index] ?? "";
    if (quote !== null) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      index += 1;
      continue;
    }

    if ((char === "'" || char === '"') && isTitleQuoteStart(title, index)) {
      quote = char;
      out += char;
      index += 1;
      continue;
    }

    if (char === "\n" || (char === "\r" && title[index + 1] === "\n")) {
      if (char === "\r") index += 1;
      index += 1;
      while (index < title.length && isWhitespace(title[index] ?? "")) {
        index += 1;
      }
      out += " ";
      continue;
    }

    if (char === "+" && title[index + 1] === "0") {
      const before = title[index - 1];
      const after = title[index + 2];
      const standaloneBefore =
        before !== undefined &&
        (before === ":" ||
          before === "," ||
          before === "[" ||
          before === "(" ||
          isWhitespace(before));
      const standaloneAfter =
        after === undefined ||
        after === "," ||
        after === "}" ||
        after === "]" ||
        after === ")" ||
        isWhitespace(after);
      if (standaloneBefore && standaloneAfter) {
        out += "0";
        index += 2;
        continue;
      }
    }

    out += char;
    index += 1;
  }
  return canonicalizeTestFrameworkWords(out);
}

export function asRecord(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} is not an object`);
  }
  return value as Record<string, unknown>;
}

export function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} is not an array`);
  return value as unknown[];
}

export async function makeTempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "parallel-blitz-verifier-"));
}

export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

async function packageBin(repoRoot: string, pkgName: string): Promise<string> {
  const packageRoot = path.join(repoRoot, "node_modules", pkgName);
  const pkgPath = path.join(packageRoot, "package.json");
  const pkg = asRecord(
    JSON.parse(await readFile(pkgPath, "utf8")),
    `${pkgName} package.json`,
  );
  const bin = pkg.bin;
  const rel =
    typeof bin === "string"
      ? bin
      : typeof bin === "object" && bin !== null
        ? (bin as Record<string, unknown>)[pkgName]
        : undefined;
  if (typeof rel !== "string") {
    throw new Error(`${pkgName} has no usable bin entry`);
  }
  const resolved = path.resolve(packageRoot, rel);
  const inside = path.relative(packageRoot, resolved);
  if (inside === "" || inside === ".." || inside.startsWith(`..${path.sep}`)) {
    throw new Error(`${pkgName} bin escapes its package`);
  }
  await access(resolved);
  return resolved;
}

async function runnerBinAt(
  directory: string,
  runner: "jest" | "vitest",
): Promise<string | null> {
  try {
    return await packageBin(directory, runner);
  } catch {
    const fallback =
      runner === "jest"
        ? path.join(directory, "node_modules", "jest", "bin", "jest.js")
        : path.join(directory, "node_modules", "vitest", "vitest.mjs");
    try {
      await access(fallback);
      return fallback;
    } catch {
      return null;
    }
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function runnerBin(
  repoRoot: string,
  runner: "jest" | "vitest",
): Promise<string> {
  let directory = path.resolve(repoRoot);
  for (;;) {
    const found = await runnerBinAt(directory, runner);
    if (found !== null) return found;
    if (await pathExists(path.join(directory, ".git"))) break;
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error(`${runner} runner bin was not found from ${repoRoot}`);
}

/**
 * Execute the repository's own runner entry point with the CLI's Node. argv is
 * passed through the injected Exec port; there is no shell, npm script, npx or
 * PATH resolution. The JSON report always goes to a verifier-owned temp file.
 */
export async function runJsonRunner(input: {
  repoRoot: string;
  exec: Exec;
  env: RunEnv;
  runner: "jest" | "vitest";
  args: readonly string[];
  bin?: string;
}): Promise<RawRun> {
  const temp = await makeTempDir();
  const outputFile = path.join(temp, `${input.runner}-result.json`);
  const started = Date.now();
  try {
    let result;
    try {
      const bin = input.bin ?? (await runnerBin(input.repoRoot, input.runner));
      result = await input.exec.run({
        argv: [
          process.execPath,
          bin,
          ...input.args,
          `--outputFile=${outputFile}`,
        ],
        cwd: input.repoRoot,
        env: { ...input.env.env, CI: "true" },
        timeoutMs: RUN_TIMEOUT_MS,
      });
    } catch (error) {
      return {
        json: undefined,
        runtimeMs: Date.now() - started,
        code: null,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        timedOut: false,
        reportError: null,
      };
    }

    let parsed: unknown;
    let reportError: RawRun["reportError"] = null;
    try {
      const reportText = await readFile(outputFile, "utf8");
      try {
        parsed = JSON.parse(reportText);
      } catch {
        reportError = "invalid-json";
      }
    } catch (error) {
      reportError =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
          ? "missing"
          : "unreadable";
    }
    return {
      json: reportError === null ? parsed : undefined,
      runtimeMs: Date.now() - started,
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut,
      reportError,
    };
  } finally {
    await removeTempDir(temp);
  }
}

/**
 * Probe source, not product JavaScript. It is written outside the checkout as a
 * .cjs file and run with the CLI's Node. createRequire is anchored at the
 * target repository's package.json, so the compiler is the repository's own
 * typescript installation rather than parallel-blitz's parser dependency.
 *
 * Deterministic config selection: use tsconfig.json when present; if it has no
 * conventional test file and tsconfig.test.json or tsconfig.spec.json exists,
 * use the first such fallback in that order. Project references are traversed
 * in declared order. The probe never emits and writes one structured JSON object.
 */
const TYPECHECK_PROBE = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const [outFile, configListFile] = process.argv.slice(2);

function write(value) {
  fs.writeFileSync(outFile, JSON.stringify(value));
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
function posix(value) {
  return value.replace(/\\/g, '/');
}

try {
  const root = process.cwd();
  const requireFromRepo = createRequire(path.join(root, 'package.json'));
  const ts = requireFromRepo('typescript');
  const configs = JSON.parse(fs.readFileSync(configListFile, 'utf8'));

  // TypeScript 7 ships the native compiler without the classic JavaScript
  // API (no ts.sys, no createProgram). The probe then drives the repository's
  // own tsc binary and reads its plain-text diagnostics and --showConfig.
  const classicApi = ts && typeof ts.createProgram === 'function' && ts.sys !== undefined;
  function tscPath() {
    const manifest = requireFromRepo.resolve('typescript/package.json');
    return path.join(path.dirname(manifest), 'bin', 'tsc');
  }
  function typescriptVersion() {
    if (classicApi) return ts.version;
    const manifest = requireFromRepo.resolve('typescript/package.json');
    return JSON.parse(fs.readFileSync(manifest, 'utf8')).version;
  }
  function runTsc(args, cwd) {
    const { spawnSync } = require('node:child_process');
    const result = spawnSync(process.execPath, [tscPath(), ...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  }
  function parseJsonc(text) {
    let out = '';
    let inString = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      const next = text[i + 1];
      if (inString) {
        out += c;
        if (c === '\\') { out += next ?? ''; i += 1; }
        else if (c === '"') inString = false;
      } else if (c === '"') { inString = true; out += c; }
      else if (c === '/' && next === '/') { while (i < text.length && text[i] !== '\n') i += 1; out += '\n'; }
      else if (c === '/' && next === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1; i += 1; }
      else out += c;
    }
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
  }

  function normalizeFile(fileName) {
    const resolved = path.resolve(fileName);
    const relative = path.relative(root, resolved);
    if (
      relative.length > 0 &&
      relative !== '..' &&
      !relative.startsWith('..' + path.sep) &&
      !path.isAbsolute(relative)
    ) {
      return posix(relative);
    }
    return posix(resolved);
  }
  function normalizeMessage(message) {
    let out = message.replace(/\s+/g, ' ').trim();
    out = out.split(root).join('<repo>');
    out = out.split(posix(root)).join('<repo>');
    out = out.split(root.replace(/\//g, '\\')).join('<repo>');
    return out;
  }
  function flatten(messageText) {
    return ts.flattenDiagnosticMessageText(messageText, '\n');
  }
  function readConfig(configFile) {
    const read = ts.readConfigFile(configFile, ts.sys.readFile);
    if (read.error) throw new Error(flatten(read.error.messageText));
    return ts.parseJsonConfigFileContent(
      read.config,
      ts.sys,
      path.dirname(configFile),
      undefined,
      configFile,
    );
  }
  function isTestFile(fileName) {
    const normalized = posix(fileName);
    return normalized.includes('/__tests__/') || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(normalized);
  }
  function firstExisting(names) {
    for (const name of names) {
      const candidate = path.join(root, name);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }
  function configFileNames(configFile) {
    if (classicApi) return readConfig(configFile).fileNames;
    const listed = runTsc(['-p', configFile, '--listFilesOnly'], root);
    return listed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.includes('/node_modules/'));
  }
  function chooseConfig() {
    const rootConfig = path.join(root, 'tsconfig.json');
    const fallbacks = ['tsconfig.test.json', 'tsconfig.spec.json'];
    if (!fs.existsSync(rootConfig)) return firstExisting(fallbacks);
    if (configFileNames(rootConfig).some(isTestFile)) return rootConfig;
    return firstExisting(fallbacks) ?? rootConfig;
  }
  // tsc's --pretty false format: 'file(line,col): error TS1234: message' or
  // 'error TS1234: message', with continuation lines indented.
  function cliDiagnostics(configFile) {
    const result = runTsc(['-p', configFile, '--noEmit', '--pretty', 'false'], root);
    const rows = [];
    for (const line of (result.stdout + result.stderr).split(/\r?\n/)) {
      if (line.trim() === '') continue;
      const located = /^(.+?)\((\d+),(\d+)\): error TS(\d+): (.*)$/.exec(line);
      const global = /^error TS(\d+): (.*)$/.exec(line);
      if (located) {
        rows.push({ file: normalizeFile(path.resolve(root, located[1])), code: Number(located[4]), message: located[5], line: Number(located[2]), column: Number(located[3]) });
      } else if (global) {
        rows.push({ file: null, code: Number(global[1]), message: global[2], line: null, column: null });
      } else if (/^\s/.test(line) && rows.length > 0) {
        rows[rows.length - 1].message += '\n' + line.trim();
      } else {
        rows.push({ file: null, code: 0, message: line.trim(), line: null, column: null });
      }
    }
    if (result.code !== 0 && rows.length === 0) {
      throw new Error('tsc exited ' + String(result.code) + ' without diagnostics');
    }
    return rows.map((row) => ({ ...row, message: normalizeMessage(row.message) }));
  }
  function cliProjectReferences(configFile) {
    let raw;
    try {
      raw = parseJsonc(fs.readFileSync(configFile, 'utf8'));
    } catch {
      return [];
    }
    const references = Array.isArray(raw.references) ? raw.references : [];
    return references
      .filter((entry) => entry && typeof entry.path === 'string')
      .map((entry) => {
        const target = path.resolve(path.dirname(configFile), entry.path);
        return fs.existsSync(target) && fs.statSync(target).isDirectory()
          ? path.join(target, 'tsconfig.json')
          : target;
      });
  }
  function convert(diagnostic) {
    let file = null;
    let line = null;
    let column = null;
    if (diagnostic.file) {
      file = normalizeFile(diagnostic.file.fileName);
      if (typeof diagnostic.start === 'number') {
        const pos = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
        line = pos.line + 1;
        column = pos.character + 1;
      }
    }
    return {
      file,
      code: diagnostic.code,
      message: normalizeMessage(flatten(diagnostic.messageText)),
      line,
      column,
    };
  }

  const configFile = chooseConfig();
  if (!configFile) throw new Error('no tsconfig.json, tsconfig.test.json or tsconfig.spec.json found');
  const diagnostics = [];
  const visited = new Set();
  // Every diagnostic row names its producing config inside the message so a
  // diagnostic moving between configs cannot cancel out in the ratchet. A
  // nested config that cannot be read contributes one row and the probe
  // continues; only the chosen config's own failure is fatal.
  function collect(config, isChosen) {
    const resolved = path.resolve(config);
    if (visited.has(resolved)) return;
    visited.add(resolved);
    const rel = normalizeFile(resolved);
    const tag = (row) => ({ ...row, message: '[' + rel + '] ' + row.message });
    if (!classicApi) {
      try {
        if (!fs.existsSync(resolved)) throw new Error('tsconfig not found: ' + rel);
        diagnostics.push(...cliDiagnostics(resolved).map(tag));
      } catch (error) {
        if (isChosen) throw error;
        diagnostics.push(tag({ file: rel, code: 0, message: normalizeMessage(messageOf(error)), line: null, column: null }));
        return;
      }
      for (const reference of cliProjectReferences(resolved)) collect(reference, false);
      return;
    }
    let parsed;
    try {
      parsed = readConfig(resolved);
    } catch (error) {
      if (isChosen) throw error;
      diagnostics.push(tag({ file: rel, code: 0, message: normalizeMessage(messageOf(error)), line: null, column: null }));
      return;
    }
    try {
      diagnostics.push(...parsed.errors.map((row) => tag(convert(row))));
      const program = ts.createProgram({
        rootNames: parsed.fileNames,
        options: parsed.options,
        projectReferences: parsed.projectReferences,
      });
      diagnostics.push(...ts.getPreEmitDiagnostics(program).map((row) => tag(convert(row))));
    } catch (error) {
      if (isChosen) throw error;
      diagnostics.push(tag({ file: rel, code: 0, message: normalizeMessage(messageOf(error)), line: null, column: null }));
      return;
    }
    for (const reference of parsed.projectReferences ?? []) {
      collect(ts.resolveProjectReferencePath(reference), false);
    }
  }
  collect(configFile, true);
  for (const config of configs) collect(config, false);

  const jestTypesConfigs = [];
  for (const config of configs) {
    try {
      let rawConfig;
      if (classicApi) {
        const read = ts.readConfigFile(path.join(root, config), ts.sys.readFile);
        if (read.error !== undefined) continue;
        rawConfig = read.config;
      } else {
        rawConfig = parseJsonc(fs.readFileSync(path.join(root, config), 'utf8'));
      }
      const options = (rawConfig ?? {}).compilerOptions ?? {};
      const types = options.types;
      if (Array.isArray(types) && types.some((entry) => entry === 'jest' || entry === '@types/jest')) {
        jestTypesConfigs.push(config);
      }
    } catch {
      // Unreadable configs already contribute a diagnostic row above.
    }
  }

  const rows = diagnostics.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  write({
    ok: true,
    typescriptVersion: typescriptVersion(),
    configFile: normalizeFile(configFile),
    diagnostics: rows,
    jestTypesConfigs,
  });
} catch (error) {
  write({ ok: false, error: messageOf(error) });
}
`;

const TSCONFIG_COMPARE_PROBE = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const [shadowRoot, outFile, configListFile] = process.argv.slice(2);

function write(value) {
  fs.writeFileSync(outFile, JSON.stringify(value));
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

try {
  const root = process.cwd();
  const requireFromRepo = createRequire(path.join(root, 'package.json'));
  const ts = requireFromRepo('typescript');
  const configs = JSON.parse(fs.readFileSync(configListFile, 'utf8'));

  // TypeScript 7 ships the native compiler without the classic JavaScript
  // API (no ts.sys, no createProgram). The probe then drives the repository's
  // own tsc binary and reads its plain-text diagnostics and --showConfig.
  const classicApi = ts && typeof ts.createProgram === 'function' && ts.sys !== undefined;
  function tscPath() {
    const manifest = requireFromRepo.resolve('typescript/package.json');
    return path.join(path.dirname(manifest), 'bin', 'tsc');
  }
  function typescriptVersion() {
    if (classicApi) return ts.version;
    const manifest = requireFromRepo.resolve('typescript/package.json');
    return JSON.parse(fs.readFileSync(manifest, 'utf8')).version;
  }
  function runTsc(args, cwd) {
    const { spawnSync } = require('node:child_process');
    const result = spawnSync(process.execPath, [tscPath(), ...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  }
  function parseJsonc(text) {
    let out = '';
    let inString = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      const next = text[i + 1];
      if (inString) {
        out += c;
        if (c === '\\') { out += next ?? ''; i += 1; }
        else if (c === '"') inString = false;
      } else if (c === '"') { inString = true; out += c; }
      else if (c === '/' && next === '/') { while (i < text.length && text[i] !== '\n') i += 1; out += '\n'; }
      else if (c === '/' && next === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1; i += 1; }
      else out += c;
    }
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
  }

  function flatten(messageText) {
    return ts.flattenDiagnosticMessageText(messageText, '\n');
  }
  function mapShadowPath(fileName) {
    const resolved = path.resolve(fileName);
    const relative = path.relative(shadowRoot, resolved);
    if (
      relative.length > 0 &&
      relative !== '..' &&
      !relative.startsWith('..' + path.sep) &&
      !path.isAbsolute(relative) &&
      !fs.existsSync(resolved)
    ) {
      // Package-hosted shared configs resolve from the target repository's
      // node_modules even when the baseline tsconfig itself comes from the
      // shadow tree. Missing local files fall back conservatively to current
      // bytes; all tracked tsconfig files are present in the shadow tree.
      return path.join(root, relative);
    }
    return resolved;
  }
  const parseHost = !classicApi ? null : {
    ...ts.sys,
    fileExists: (fileName) => ts.sys.fileExists(mapShadowPath(fileName)),
    readFile: (fileName) => ts.sys.readFile(mapShadowPath(fileName)),
    directoryExists: ts.sys.directoryExists
      ? (fileName) => ts.sys.directoryExists(mapShadowPath(fileName))
      : undefined,
    realpath: ts.sys.realpath
      ? (fileName) => ts.sys.realpath(mapShadowPath(fileName))
      : undefined,
  };
  function parseOptions(configFile) {
    if (!classicApi) {
      // --showConfig prints the config with every extends merged in.
      const shown = runTsc(['-p', configFile, '--showConfig'], root);
      if (shown.code !== 0) {
        throw new Error(configFile + ': tsc --showConfig exited ' + String(shown.code) + ': ' + (shown.stdout + shown.stderr).trim());
      }
      return JSON.parse(shown.stdout).compilerOptions ?? {};
    }
    const read = ts.readConfigFile(configFile, (fileName) => ts.sys.readFile(mapShadowPath(fileName)));
    if (read.error) throw new Error(configFile + ': ' + flatten(read.error.messageText));
    const parsed = ts.parseJsonConfigFileContent(
      read.config,
      parseHost,
      path.dirname(configFile),
      undefined,
      configFile,
    );
    return parsed.options;
  }
  function effectiveStrict(options, name) {
    if (typeof options[name] === 'boolean') return options[name];
    return options.strict === true;
  }
  function booleanValue(options, name) {
    return options[name] === true;
  }

  const strictFamily = [
    'noImplicitAny',
    'strictNullChecks',
    'strictFunctionTypes',
    'strictBindCallApply',
    'strictPropertyInitialization',
    'noImplicitThis',
    'alwaysStrict',
    'useUnknownInCatchVariables',
    'strictBuiltinIteratorReturn',
  ];
  const independentStrict = [
    'noUncheckedIndexedAccess',
    'exactOptionalPropertyTypes',
    'noImplicitReturns',
    'noFallthroughCasesInSwitch',
    'noImplicitOverride',
    'noPropertyAccessFromIndexSignature',
    'noUnusedLocals',
    'noUnusedParameters',
    'checkJs',
  ];
  const inverseLoosening = [
    'skipLibCheck',
    'skipDefaultLibCheck',
    'allowUnreachableCode',
    'allowUnusedLabels',
    'suppressImplicitAnyIndexErrors',
  ];
  const problems = [];
  for (const config of configs) {
    const before = parseOptions(path.join(shadowRoot, config));
    const after = parseOptions(path.join(root, config));
    if (before.strict === true && after.strict !== true) {
      problems.push(config + ': strict true -> ' + String(after.strict));
    }
    for (const name of strictFamily) {
      const b = effectiveStrict(before, name);
      const a = effectiveStrict(after, name);
      if (b === true && a !== true) {
        problems.push(config + ': ' + name + ' true -> ' + String(a));
      }
    }
    for (const name of independentStrict) {
      const b = booleanValue(before, name);
      const a = booleanValue(after, name);
      if (b && !a) problems.push(config + ': ' + name + ' true -> false');
    }
    for (const name of inverseLoosening) {
      const b = booleanValue(before, name);
      const a = booleanValue(after, name);
      if (!b && a) problems.push(config + ': ' + name + ' false -> true');
    }
  }
  write({ ok: true, problems });
} catch (error) {
  write({ ok: false, error: messageOf(error) });
}
`;

/** Sorted tracked `tsconfig*.json` files at any depth, per HEAD's index. */
async function gitPrefix(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
): Promise<string> {
  const result = await exec.run({
    argv: ["git", ...readOnlyGitArgs(["rev-parse", "--show-prefix"])],
    cwd: repoRoot,
    env: readOnlyGitEnv(env).env,
    timeoutMs: 30_000,
  });
  if (result.code !== 0 || result.timedOut) {
    throw new Error(
      `git rev-parse --show-prefix failed (${exitStructure(result.code, result.timedOut)})`,
    );
  }
  return result.stdout.trim().replace(/\/+$/, "");
}

export async function listTrackedTsConfigs(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
  options: { wholeRepo?: boolean } = {},
): Promise<string[]> {
  const listed = await exec.run({
    argv: [
      "git",
      ...readOnlyGitArgs(
        options.wholeRepo === true
          ? ["ls-files", "-z", "--full-name", ":/"]
          : ["ls-files", "-z"],
      ),
    ],
    cwd: repoRoot,
    env: readOnlyGitEnv(env).env,
    timeoutMs: 30_000,
  });
  if (listed.code !== 0 || listed.timedOut) {
    throw new Error(
      `git ls-files failed for tsconfig listing (${exitStructure(listed.code, listed.timedOut)})`,
    );
  }
  return listed.stdout
    .split("\0")
    .filter((file) => /(?:^|\/)tsconfig[^/]*\.json$/i.test(file))
    .sort();
}

let baselineRef = "HEAD";

/** The commit the gates compare against: HEAD during a run (the worktree was clean). */
export function gateBaselineRef(): string {
  return baselineRef;
}

/**
 * Runs `fn` with the gates comparing against `ref` instead of HEAD. `verify`
 * uses the run's base commit, since the user may have committed the migration.
 */
export async function withGateBaselineRef<T>(
  ref: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = baselineRef;
  baselineRef = ref;
  try {
    return await fn();
  } finally {
    baselineRef = previous;
  }
}

/**
 * Detect compiler-option loosening against the committed baseline. The shadow
 * tree contains only tracked tsconfig files, so extends clauses resolve
 * relative to their baseline versions without copying repository source.
 */
export async function captureTsConfigLoosening(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
): Promise<readonly string[]> {
  const configs = await listTrackedTsConfigs(repoRoot, exec, env);
  if (configs.length === 0) return [];

  const temp = await makeTempDir();
  try {
    // The shadow tree mirrors the repository from its top level, so a
    // workspace package's config that extends a config above the package
    // (../../tsconfig.base.json) still resolves to the baseline bytes.
    const prefix = await gitPrefix(repoRoot, exec, env);
    const shadowTop = path.join(temp, "baseline-configs");
    const shadow =
      prefix === "" ? shadowTop : path.join(shadowTop, ...prefix.split("/"));
    await mkdir(shadow, { recursive: true });
    const shadowConfigs =
      prefix === ""
        ? configs
        : await listTrackedTsConfigs(repoRoot, exec, env, { wholeRepo: true });
    for (const config of shadowConfigs) {
      const result = await exec.run({
        argv: [
          "git",
          ...readOnlyGitArgs([
            "show",
            prefix === ""
              ? `${baselineRef}:./${config}`
              : `${baselineRef}:${config}`,
          ]),
        ],
        cwd: repoRoot,
        env: readOnlyGitEnv(env).env,
        timeoutMs: 30_000,
      });
      if (result.code !== 0 || result.timedOut) {
        throw new Error(
          `git show failed for baseline config ${config} (${exitStructure(result.code, result.timedOut)})`,
        );
      }
      const target = path.join(shadowTop, ...config.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, result.stdout, "utf8");
    }
    // Configs that extend an installed package (@tsconfig/node20) resolve
    // through node_modules; link the real ones beside the shadow configs.
    const top =
      prefix === ""
        ? repoRoot
        : path.resolve(repoRoot, ...prefix.split("/").map(() => ".."));
    for (const [from, to] of [
      [repoRoot, shadow],
      [top, shadowTop],
    ] as const) {
      const modules = path.join(from, "node_modules");
      const link = path.join(to, "node_modules");
      if (existsSync(modules) && !existsSync(link)) {
        await symlink(modules, link, "dir");
      }
    }
    const probe = path.join(temp, "tsconfig-compare-probe.cjs");
    const output = path.join(temp, "tsconfig-compare.json");
    const configList = path.join(temp, "configs.json");
    await writeFile(probe, TSCONFIG_COMPARE_PROBE, "utf8");
    await writeFile(configList, JSON.stringify(configs), "utf8");
    const result = await exec.run({
      argv: [process.execPath, probe, shadow, output, configList],
      cwd: repoRoot,
      env: { ...env.env, CI: "true" },
      timeoutMs: TYPECHECK_TIMEOUT_MS,
    });
    if (result.code !== 0 || result.timedOut) {
      throw new Error(
        `tsconfig comparison probe failed (${exitStructure(result.code, result.timedOut)})`,
      );
    }
    const decoded = asRecord(
      JSON.parse(await readFile(output, "utf8")),
      "tsconfig comparison output",
    );
    if (decoded.ok !== true) {
      throw new Error(
        `tsconfig comparison probe failed: ${typeof decoded.error === "string" ? decoded.error : "unknown error"}`,
      );
    }
    return asArray(decoded.problems, "tsconfig loosening problems").map(
      (row) => {
        if (typeof row !== "string")
          throw new Error("invalid tsconfig loosening row");
        return row;
      },
    );
  } finally {
    await removeTempDir(temp);
  }
}

function parseDiagnostic(row: unknown): TypeDiagnostic {
  const value = asRecord(row, "typecheck diagnostic");
  const file = value.file;
  const code = value.code;
  const message = value.message;
  const line = value.line;
  const column = value.column;
  if (
    (file !== null && typeof file !== "string") ||
    typeof code !== "number" ||
    typeof message !== "string" ||
    (line !== null && typeof line !== "number") ||
    (column !== null && typeof column !== "number")
  ) {
    throw new Error("typecheck diagnostic has an invalid shape");
  }
  return { file, code, message, line, column };
}

export interface TypeDiagnosticsCapture {
  readonly diagnostics: readonly TypeDiagnostic[];
  readonly jestTypesConfigs: readonly string[];
  /** Tracked tsconfig files that were checked; 0 for a JavaScript project. */
  readonly configCount: number;
}

export async function captureTypeDiagnostics(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
): Promise<TypeDiagnosticsCapture> {
  const configs = await listTrackedTsConfigs(repoRoot, exec, env);
  // A JavaScript project has no tsconfig and nothing to typecheck.
  if (configs.length === 0) {
    return { diagnostics: [], jestTypesConfigs: [], configCount: 0 };
  }
  const temp = await makeTempDir();
  try {
    const probe = path.join(temp, "typecheck-probe.cjs");
    const output = path.join(temp, "diagnostics.json");
    const configList = path.join(temp, "tsconfigs.json");
    await writeFile(probe, TYPECHECK_PROBE, "utf8");
    await writeFile(configList, JSON.stringify(configs), "utf8");
    let result;
    try {
      result = await exec.run({
        argv: [process.execPath, probe, output, configList],
        cwd: repoRoot,
        env: { ...env.env, CI: "true" },
        timeoutMs: TYPECHECK_TIMEOUT_MS,
      });
    } catch (error) {
      throw new Error(
        `typecheck probe exec failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (result.code !== 0 || result.timedOut) {
      throw new Error(
        `typecheck probe failed (${exitStructure(result.code, result.timedOut)})`,
      );
    }
    const decoded = asRecord(
      JSON.parse(await readFile(output, "utf8")),
      "typecheck probe output",
    );
    if (decoded.ok !== true) {
      throw new Error(
        `typecheck probe failed: ${typeof decoded.error === "string" ? decoded.error : "unknown error"}`,
      );
    }
    const jestTypesConfigs = asArray(
      decoded.jestTypesConfigs ?? [],
      "jest types configs",
    ).map((row) => {
      if (typeof row !== "string") {
        throw new Error("invalid jest types config row");
      }
      return row;
    });
    return {
      diagnostics: asArray(decoded.diagnostics, "typecheck diagnostics").map(
        parseDiagnostic,
      ),
      jestTypesConfigs,
      configCount: configs.length,
    };
  } finally {
    await removeTempDir(temp);
  }
}
