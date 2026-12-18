import path from "node:path";
import jscodeshift from "jscodeshift";
import type { Plan, TestCommand } from "../../../contracts/index.js";
import type { JestConfigInfo } from "../jest-config.js";
import { Refusal } from "../../../contracts/index.js";
import { normalizeRelativePath } from "../fs-utils.js";

export const j = jscodeshift.withParser("tsx");

export const LOCKFILES = [
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isRootTsconfig(file: string): boolean {
  return !file.includes("/") && isTsconfigFile(file);
}

export function isTsconfigFile(file: string): boolean {
  return /^tsconfig(?:[.-][^/]*)?\.json$/.test(path.posix.basename(file));
}

export function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export function resolveConfiguredFile(
  repoRoot: string,
  rootDir: string,
  configured: string,
): string | null {
  let value = configured;
  if (value.startsWith("<rootDir>")) {
    value = value.slice("<rootDir>".length);
  }
  if (value.startsWith("./")) {
    value = value.slice(2);
  }
  if (value.startsWith("/")) {
    value = value.slice(1);
  }
  const base =
    rootDir === "."
      ? ""
      : normalizeRelativePath(rootDir.replace(/^<rootDir>\/?/, ""));
  const relative = normalizeRelativePath(path.posix.join(base, value));
  return relative.includes("..") ? null : relative;
}

export function tokenizeTestScript(script: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  const flush = () => {
    if (current.length > 0) {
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
      flush();
      continue;
    }
    if (char === "&" || char === ";") {
      flush();
      if (char === "&" && script[index + 1] === "&") {
        tokens.push("&&");
        index += 1;
      } else {
        tokens.push(char);
      }
      continue;
    }
    current += char;
  }
  if (quote !== null) return null;
  flush();
  return tokens;
}

function unsupportedTestScript(piece: string): never {
  throw new Refusal(
    "unsupported-test-script",
    `unsupported test script piece: ${piece}`,
  );
}

const JEST_CONFIG_FILE_PATTERN =
  /^(?:\.\/)?[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*\.(?:json|js|cjs|mjs|ts)$/;

const DENIED_TEST_ENV_EXACT = new Set([
  "PATH",
  "PATHEXT",
  "COMSPEC",
  "SHELL",
  "IFS",
  "ENV",
  "BASH_ENV",
  "HOME",
  "USERPROFILE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_EXTRA_CA_CERTS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_AUTH_TOKEN",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
]);

const DENIED_TEST_ENV_PREFIXES = [
  "NPM_",
  "YARN_",
  "PNPM_",
  "COREPACK_",
  "GIT_",
  "SSH_",
  "LD_",
  "DYLD_",
  "ANTHROPIC_",
  "OPENAI_",
  "GITHUB_",
  "GH_",
  "PARALLEL_BLITZ_",
  "AWS_",
  "AZURE_",
  "GCP_",
  "GOOGLE_",
];

const DENIED_TEST_ENV_SUFFIXES = [
  "_TOKEN",
  "_SECRET",
  "_KEY",
  "_PASSWORD",
  "_CREDENTIAL",
  "_CREDENTIALS",
];

function isDeniedTestEnvName(name: string): boolean {
  const normalized = name.toUpperCase();
  return (
    DENIED_TEST_ENV_EXACT.has(normalized) ||
    DENIED_TEST_ENV_PREFIXES.some((prefix) => normalized.startsWith(prefix)) ||
    DENIED_TEST_ENV_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  );
}

const ALLOWED_JEST_NODE_OPTIONS = new Set([
  "--experimental-vm-modules",
  "--no-warnings",
  "--no-warnings=ExperimentalWarning",
]);

function parseJestNodeOptions(value: string): string | null {
  const tokens = value.split(/\s+/).filter((token) => token.length > 0);
  if (
    !tokens.includes("--experimental-vm-modules") ||
    new Set(tokens).size !== tokens.length ||
    !tokens.every((token) => ALLOWED_JEST_NODE_OPTIONS.has(token))
  ) {
    return null;
  }
  return tokens.join(" ");
}

const DIRECT_JEST_RUNNERS = new Set([
  "./node_modules/jest/bin/jest.js",
  "node_modules/jest/bin/jest.js",
]);

const ALLOWED_COVERAGE_REPORTERS = new Set([
  "json",
  "json-summary",
  "lcov",
  "lcovonly",
  "text",
  "text-summary",
  "html",
  "clover",
  "cobertura",
]);

const NODE_JEST_RUNNERS = new Set([
  "./node_modules/jest/bin/jest.js",
  "node_modules/jest/bin/jest.js",
  "./node_modules/.bin/jest",
  "node_modules/.bin/jest",
]);

function isJestRunnerToken(token: string): boolean {
  return (
    token === "jest" || token.endsWith("/jest") || token.endsWith("/jest.js")
  );
}

export function testScriptInvokesJest(script: string): boolean {
  const tokens = tokenizeTestScript(script);
  if (tokens === null) return false;
  let index = 0;
  if (tokens[index] === "cross-env") index += 1;
  while (
    index < tokens.length &&
    /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")
  ) {
    index += 1;
  }
  const command = tokens[index] ?? "";
  if (isJestRunnerToken(command)) return true;
  if (command === "npx") {
    let runnerIndex = index + 1;
    while ((tokens[runnerIndex] ?? "").startsWith("-")) runnerIndex += 1;
    return isJestRunnerToken(tokens[runnerIndex] ?? "");
  }
  if (command === "node") {
    return tokens
      .slice(index + 1)
      .some((token) => NODE_JEST_RUNNERS.has(token));
  }
  return false;
}

function sameStrings(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function sameEnv(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        left[key] === right[key],
    )
  );
}

export function sameTestCommandHead(
  left: TestCommand,
  right: TestCommand,
): boolean {
  return (
    left.coverage === right.coverage &&
    left.jestConfigFile === right.jestConfigFile &&
    left.jestNodeOptions === right.jestNodeOptions &&
    sameStrings(left.jestArgs, right.jestArgs) &&
    sameStrings(left.coverageReporters, right.coverageReporters) &&
    left.watch === right.watch &&
    left.forceExit === right.forceExit &&
    sameEnv(left.env, right.env)
  );
}

export function testScriptsRunSameJestCommand(
  testScript: string | undefined,
  siblingScript: string | undefined,
): boolean {
  if (testScript === undefined || siblingScript === undefined) return false;
  try {
    const testCommand = parseTestScript(testScript);
    const siblingCommand = parseTestScript(siblingScript);
    return (
      siblingCommand.scriptTail === undefined &&
      sameTestCommandHead(siblingCommand, testCommand)
    );
  } catch {
    return false;
  }
}

const PACKAGE_SCRIPT_HEAD_PATTERN =
  /^(?:npm run|pnpm run|pnpm|yarn run|yarn) [A-Za-z0-9:_-]+$/;

function splitTestScriptTail(script: string): {
  readonly head: string;
  readonly scriptHead?: string;
  readonly scriptTail?: string;
} {
  const operators: { readonly token: string; readonly index: number }[] = [];
  let quote: string | null = null;
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index] ?? "";
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "&" || char === ";" || char === "|") {
      if (char === "&" && script[index + 1] === "&") {
        operators.push({ token: "&&", index });
        index += 1;
      } else {
        operators.push({ token: char, index });
      }
    }
  }
  if (operators.length === 0) return { head: script };
  const first = operators[0];
  if (first === undefined || first.token !== "&&") {
    unsupportedTestScript(first?.token ?? "shell operator");
  }
  const extra = operators[1];
  if (extra !== undefined) unsupportedTestScript(extra.token);
  const head = script.slice(0, first.index);
  const scriptTail = script.slice(first.index + 2).trim();
  if (head.trim() === "" || scriptTail === "") {
    unsupportedTestScript("&&");
  }
  if (!testScriptInvokesJest(head) && testScriptInvokesJest(scriptTail)) {
    const scriptHead = head.trim();
    if (!PACKAGE_SCRIPT_HEAD_PATTERN.test(scriptHead)) {
      unsupportedTestScript(scriptHead);
    }
    return { head: scriptTail, scriptHead };
  }
  if (testScriptInvokesJest(scriptTail)) {
    unsupportedTestScript(scriptTail);
  }
  return { head, scriptTail };
}

export function parseTestScript(script: string | undefined): TestCommand {
  if (script === undefined || script.trim() === "") {
    return { env: {}, jestArgs: [], coverage: false };
  }
  const { head, scriptHead, scriptTail } = splitTestScriptTail(script);
  const tokens = tokenizeTestScript(head);
  if (tokens === null) unsupportedTestScript("unterminated quote");
  if (tokens.includes("&&") || tokens.includes("&") || tokens.includes(";")) {
    unsupportedTestScript(
      tokens.find((token) => ["&&", "&", ";"].includes(token)) ??
        "shell operator",
    );
  }
  let index = 0;
  if (tokens[index] === "cross-env") index += 1;
  const env: Record<string, string> = {};
  let jestNodeOptions: string | undefined;
  while (index < tokens.length) {
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(
      tokens[index] ?? "",
    );
    if (assignment === null) break;
    const name = assignment[1] ?? "";
    if (name === "NODE_OPTIONS") {
      const parsedNodeOptions = parseJestNodeOptions(assignment[2] ?? "");
      if (parsedNodeOptions === null || jestNodeOptions !== undefined) {
        throw new Refusal(
          "unsupported-test-script",
          `unsafe test script environment variable: ${name}`,
        );
      }
      jestNodeOptions = parsedNodeOptions;
      index += 1;
      continue;
    }
    if (isDeniedTestEnvName(name)) {
      throw new Refusal(
        "unsupported-test-script",
        `unsafe test script environment variable: ${name}`,
      );
    }
    env[name] = assignment[2] ?? "";
    index += 1;
  }
  if (tokens[index] === "npx" && tokens[index + 1] === "jest") {
    index += 2;
  } else if (tokens[index] === "jest") {
    index += 1;
  } else if (tokens[index] === "node") {
    let runnerIndex = index + 1;
    const usesExperimentalVmModules =
      tokens[runnerIndex] === "--experimental-vm-modules";
    if (usesExperimentalVmModules) runnerIndex += 1;
    if (!DIRECT_JEST_RUNNERS.has(tokens[runnerIndex] ?? "")) {
      unsupportedTestScript(tokens[runnerIndex] ?? tokens[index] ?? "node");
    }
    if (usesExperimentalVmModules && jestNodeOptions === undefined) {
      jestNodeOptions = "--experimental-vm-modules";
    }
    index = runnerIndex + 1;
  } else {
    unsupportedTestScript(tokens[index] ?? "missing jest runner");
  }
  const jestArgs: string[] = [];
  const reporters = new Set<string>();
  const coverageReporters: string[] = [];
  let coverage = false;
  let jestConfigFile: string | undefined;
  let watchControlSeen = false;
  let watch = false;
  let forceExit = false;
  let bailSeen = false;
  let maxWorkersSeen = false;
  for (; index < tokens.length; index += 1) {
    const flag = tokens[index] ?? "";
    if (flag === "--coverage") coverage = true;
    else if (
      flag === "--coverageReporters" ||
      flag.startsWith("--coverageReporters=")
    ) {
      const inline = flag.startsWith("--coverageReporters=");
      const values: string[] = [];
      if (inline) {
        values.push(flag.slice("--coverageReporters=".length));
      } else {
        let cursor = index + 1;
        while (
          cursor < tokens.length &&
          !(tokens[cursor] ?? "").startsWith("-")
        ) {
          values.push(tokens[cursor] ?? "");
          cursor += 1;
        }
        if (values.length === 0) unsupportedTestScript(flag);
        index = cursor - 1;
      }
      for (const reporter of values) {
        if (
          !ALLOWED_COVERAGE_REPORTERS.has(reporter) ||
          coverageReporters.includes(reporter)
        ) {
          unsupportedTestScript(reporter === "" ? flag : reporter);
        }
        coverageReporters.push(reporter);
      }
    } else if (
      flag === "--config" ||
      flag === "-c" ||
      flag.startsWith("--config=")
    ) {
      const inline = flag.startsWith("--config=");
      const value = inline ? flag.slice("--config=".length) : tokens[index + 1];
      if (!inline && tokens[index + 1] === undefined) {
        continue;
      }
      if (
        jestConfigFile !== undefined ||
        value === undefined ||
        !JEST_CONFIG_FILE_PATTERN.test(value) ||
        value.split("/").includes("..")
      ) {
        unsupportedTestScript(flag);
      }
      jestConfigFile = value.startsWith("./") ? value.slice(2) : value;
      if (!inline) index += 1;
    } else if (flag === "--ci" || flag === "--verbose") continue;
    else if (
      flag === "--watch" ||
      flag === "--watchAll" ||
      flag === "--watch=false" ||
      flag === "--watchAll=false"
    ) {
      if (watchControlSeen) unsupportedTestScript(flag);
      watchControlSeen = true;
      watch = !flag.endsWith("=false");
    } else if (flag === "--forceExit") {
      if (forceExit) unsupportedTestScript(flag);
      forceExit = true;
    } else if (
      flag === "--bail" ||
      flag === "-b" ||
      flag.startsWith("--bail=")
    ) {
      if (bailSeen) unsupportedTestScript(flag);
      bailSeen = true;
      let value = "1";
      if (flag.startsWith("--bail=")) {
        value = flag.slice("--bail=".length);
      } else if (/^\d+$/.test(tokens[index + 1] ?? "")) {
        value = tokens[index + 1] ?? "1";
        index += 1;
      }
      if (!/^\d+$/.test(value)) unsupportedTestScript(flag);
      jestArgs.push(`--bail=${value}`);
    } else if (flag === "--reporters" || flag.startsWith("--reporters=")) {
      const twoToken = flag === "--reporters";
      const reporter = twoToken
        ? tokens[index + 1]
        : flag.slice("--reporters=".length);
      if (
        (reporter === "default" || reporter === "jest-junit") &&
        !reporters.has(reporter)
      ) {
        reporters.add(reporter);
        jestArgs.push(`--reporters=${reporter}`);
        if (twoToken) index += 1;
      } else unsupportedTestScript(flag);
    } else if (/^--maxWorkers=[1-9]\d*%?$/.test(flag)) {
      if (maxWorkersSeen) unsupportedTestScript(flag);
      maxWorkersSeen = true;
      jestArgs.push(flag);
    } else if (
      flag === "--maxWorkers" &&
      /^[1-9]\d*%?$/.test(tokens[index + 1] ?? "")
    ) {
      if (maxWorkersSeen) unsupportedTestScript(flag);
      maxWorkersSeen = true;
      jestArgs.push(`--maxWorkers=${tokens[index + 1] ?? ""}`);
      index += 1;
    } else if (flag === "-i") {
      jestArgs.push("--runInBand");
    } else if (
      flag === "--runInBand" ||
      flag === "--silent" ||
      flag === "--passWithNoTests" ||
      /^--testTimeout=\d+$/.test(flag)
    ) {
      jestArgs.push(flag);
    } else unsupportedTestScript(flag);
  }
  return {
    env,
    jestArgs,
    coverage,
    ...(watch ? { watch } : {}),
    ...(forceExit ? { forceExit } : {}),
    ...(coverageReporters.length === 0 ? {} : { coverageReporters }),
    ...(jestConfigFile === undefined ? {} : { jestConfigFile }),
    ...(jestNodeOptions === undefined ? {} : { jestNodeOptions }),
    ...(scriptHead === undefined ? {} : { scriptHead }),
    ...(scriptTail === undefined ? {} : { scriptTail }),
  };
}

export function clearCacheOnlyJestArgs(args: readonly string[]): boolean {
  let clearCache = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--clearCache") {
      clearCache = true;
      continue;
    }
    if (arg?.startsWith("--config=") && arg.length > "--config=".length) {
      continue;
    }
    if (
      (arg === "-c" || arg === "--config") &&
      args[index + 1] !== undefined &&
      !(args[index + 1] ?? "").startsWith("-")
    ) {
      index += 1;
      continue;
    }
    return false;
  }
  return clearCache;
}

export function isJestClearCacheScript(script: string): boolean {
  const tokens = tokenizeTestScript(script);
  return (
    tokens !== null &&
    tokens[0] === "jest" &&
    clearCacheOnlyJestArgs(tokens.slice(1))
  );
}

/** The gaps of each Jest config read for the plan, as plan rows. */
export function configGapRows(
  configs: readonly JestConfigInfo[],
): Pick<Plan, "configGaps"> {
  const rows = configs.flatMap((config) =>
    config.gaps.map((gap) => ({
      file: config.configPath ?? "package.json",
      ...gap,
    })),
  );
  return rows.length === 0 ? {} : { configGaps: rows };
}
