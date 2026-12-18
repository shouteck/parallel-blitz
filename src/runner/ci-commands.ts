import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { parse } from "yaml";

import { Refusal, type JestCoexistMigration } from "../contracts/index.js";
import { testScriptsRunSameJestCommand } from "../engine/index.js";

type ScriptMap = Record<string, string>;
type YamlObject = Record<string, unknown>;

interface CiProblem {
  file: string;
  reason: string;
  flag?: string;
}
interface ScriptCall {
  script: string;
  args: string[];
  dynamic: boolean;
}
export interface ShellCommand {
  text: string;
  tokens: string[];
  whitespaceTokens: string[];
  substitutions: string[];
}

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const VALUE_FLAGS = new Set([
  "--prefix",
  "-C",
  "--cwd",
  "--dir",
  "--workspace",
  "-w",
  "--filter",
  "-F",
  "--registry",
  "--loglevel",
]);
const ANOTHER_PACKAGE_FLAGS = new Set(["--prefix", "-C", "--cwd", "--dir"]);
const ACCEPTED_FLAGS = new Set([
  "--silent",
  "--passWithNoTests",
  "--no-file-parallelism",
]);
const SHELL_WORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "do",
  "done",
  "while",
  "until",
  "for",
  "case",
  "esac",
  "!",
]);
const NON_JEST_COMMANDS = new Set([
  "echo",
  "printf",
  "grep",
  "cat",
  "ls",
  "cd",
  "cp",
  "mv",
  "rm",
  "test",
]);
const PACKAGE_READ_COMMANDS = new Set([
  "install",
  "i",
  "add",
  "remove",
  "uninstall",
  "ls",
  "list",
  "why",
  "info",
  "view",
  "outdated",
  "update",
]);

function asObject(value: unknown): YamlObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as YamlObject)
    : null;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readScripts(packageText: string): ScriptMap {
  try {
    const packageJson = asObject(JSON.parse(packageText));
    const scriptObject = asObject(packageJson?.scripts);
    const scripts: ScriptMap = {};
    for (const [name, value] of Object.entries(scriptObject ?? {})) {
      if (typeof value === "string") scripts[name] = value;
    }
    return scripts;
  } catch {
    return {};
  }
}

function migrationRewrites(
  name: string,
  scripts: ScriptMap,
  migratedScript: string | undefined,
): boolean {
  if (name === "test" || name === migratedScript) return true;
  const value = (scripts[name] ?? "").trim();
  // The scripts rewritePackageJson turns into a Vitest command.
  if (
    value === "jest" ||
    value === "jest --coverage" ||
    value === "jest --updateSnapshot" ||
    value === "jest -u" ||
    /^jest\s+--(?:watch|watchAll)$/.test(value)
  ) {
    return true;
  }
  return testScriptsRunSameJestCommand(scripts.test, scripts[name]);
}

function isRootDirectory(value: unknown): boolean {
  const normalized = stringValue(value).replaceAll("\\", "/").trim();
  if (normalized === "" || normalized === "." || normalized === "./")
    return true;
  // `${{ github.workspace }}` is the root; any other expression in a working
  // directory can't be known, so the step is inspected as if at the root.
  return normalized.includes("${{");
}

function stripComments(source: string): string {
  let output = "";
  let quote = "";
  let escaped = false;
  let wordStart = true;
  let inComment = false;
  for (const character of source) {
    if (inComment) {
      if (character === "\n") {
        output += "\n";
        inComment = false;
        wordStart = true;
      }
      continue;
    }
    if (escaped) {
      output += character;
      escaped = false;
      wordStart = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      output += character;
      escaped = true;
      wordStart = false;
      continue;
    }
    if (quote !== "") {
      output += character;
      if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      output += character;
      wordStart = false;
      continue;
    }
    if (character === "#" && wordStart) {
      inComment = true;
      continue;
    }
    output += character;
    wordStart = /\s/.test(character);
  }
  return output;
}

// scanSubstitution returns the index one past the `)` closing the `$(` at
// start, or the input length when unterminated. Quotes and escapes inside are
// honored so a quoted paren doesn't close early.
function scanSubstitution(input: string, start: number): number {
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = start + 1; index < input.length; index += 1) {
    const character = input[index] ?? "";
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== "") {
      if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return input.length;
}

function splitCommands(source: string): string[] {
  const input = stripComments(source).replace(/\\[ \t]*\r?\n/g, " ");
  const commands: string[] = [];
  let current = "";
  let quote = "";
  let escaped = false;
  let dollarBraceDepth = 0;
  const finish = (): void => {
    if (current.trim() !== "") commands.push(current.trim());
    current = "";
  };
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index] ?? "";
    const next = input[index + 1] ?? "";
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      current += character;
      escaped = true;
      continue;
    }
    if (character === "$" && next === "(" && quote !== "'") {
      const end = scanSubstitution(input, index);
      current += input.slice(index, end);
      index = end - 1;
      continue;
    }
    if (quote !== "") {
      current += character;
      if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      current += character;
      continue;
    }
    if (character === "$" && next === "{") {
      dollarBraceDepth += 1;
      current += character;
      continue;
    }
    if (dollarBraceDepth > 0) {
      if (character === "{") dollarBraceDepth += 1;
      if (character === "}") dollarBraceDepth -= 1;
      current += character;
      continue;
    }
    if (
      character === "\n" ||
      character === ";" ||
      character === "|" ||
      character === "&" ||
      character === "(" ||
      character === ")" ||
      character === "{" ||
      character === "}"
    ) {
      finish();
      if (
        (character === "&" && next === "&") ||
        (character === "|" && next === "|")
      )
        index += 1;
      continue;
    }
    current += character;
  }
  finish();
  return commands;
}

interface LexedCommand {
  tokens: string[];
  whitespaceTokens: string[];
  substitutions: string[];
}

// Substitutions run inside `${VAR:-$(cmd)}` expansions too; collect them out
// of a verbatim region. Single-quoted text stays literal.
function collectSubstitutions(text: string, into: string[]): void {
  let quote = "";
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    const next = text[index + 1] ?? "";
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote === "'") {
      if (character === "'") quote = "";
      continue;
    }
    if (character === "$" && next === "(") {
      const end = scanSubstitution(text, index);
      into.push(text.slice(index + 2, Math.max(index + 2, end - 1)));
      index = end - 1;
      continue;
    }
    if (quote === '"') {
      if (character === '"') quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    }
  }
}

function dropRedirections(tokens: string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    const redirection = /^(\d*)(>>?|<<?)(&\d+)?$/.exec(token);
    if (redirection !== null) {
      if (redirection[3] === undefined) index += 1;
      continue;
    }
    kept.push(token);
  }
  return kept;
}

function lexCommand(command: string): LexedCommand {
  const tokens: string[] = [];
  const whitespaceTokens: string[] = [];
  const substitutions: string[] = [];
  let current = "";
  let quote = "";
  let escaped = false;
  // Whitespace inside a quoted or escaped word means the word may hold a
  // nested command (`bash -c "..."`). Whitespace inside a verbatim expansion
  // (`${VAR:-...}`, `${{ ... }}`) is expansion syntax, not command text.
  let quotedWhitespace = false;
  const append = (text: string): void => {
    if (/\s/.test(text)) quotedWhitespace = true;
    current += text;
  };
  const finish = (): void => {
    if (current !== "") {
      tokens.push(current);
      if (quotedWhitespace) whitespaceTokens.push(current);
    }
    current = "";
    quotedWhitespace = false;
  };
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index] ?? "";
    const next = command[index + 1] ?? "";
    if (escaped) {
      append(character);
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote === "'") {
      if (character === "'") quote = "";
      else append(character);
      continue;
    }
    if (character === "$" && next === "(") {
      const end = scanSubstitution(command, index);
      substitutions.push(
        command.slice(index + 2, Math.max(index + 2, end - 1)),
      );
      // What the substitution expands to can't be known; the marker keeps
      // the word an unchecked argument.
      current += "$";
      index = end - 1;
      continue;
    }
    if (character === "$" && next === "{") {
      const githubExpression = command[index + 2] === "{";
      let end: number;
      if (githubExpression) {
        const close = command.indexOf("}}", index + 3);
        end = close < 0 ? command.length : close + 2;
      } else {
        const close = command.indexOf("}", index + 2);
        end = close < 0 ? command.length : close + 1;
      }
      const region = command.slice(index, end);
      collectSubstitutions(region, substitutions);
      current += region;
      index = end - 1;
      continue;
    }
    if (quote === '"') {
      if (character === '"') quote = "";
      else append(character);
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      finish();
      continue;
    }
    current += character;
  }
  finish();
  const words = dropRedirections(tokens);
  while (words.length > 0 && SHELL_WORDS.has(words[0] ?? "")) words.shift();
  return { tokens: words, whitespaceTokens, substitutions };
}

export function commandsFromText(source: string): ShellCommand[] {
  return splitCommands(source)
    .map((text) => ({ text, ...lexCommand(text) }))
    .filter(
      (command) =>
        command.tokens.length > 0 ||
        command.whitespaceTokens.length > 0 ||
        command.substitutions.length > 0,
    );
}

function hasAnotherPackageFlag(tokens: string[]): boolean {
  return tokens.some((token) => {
    if (ANOTHER_PACKAGE_FLAGS.has(token)) return true;
    if (
      token.startsWith("--prefix=") ||
      token.startsWith("--cwd=") ||
      token.startsWith("--dir=")
    )
      return true;
    return token.startsWith("-C") && token.length > 2;
  });
}

function consumePackageFlags(tokens: string[], start: number): number {
  let index = start;
  while ((tokens[index] ?? "").startsWith("-")) {
    const token = tokens[index] ?? "";
    if (token === "--") return index;
    if (VALUE_FLAGS.has(token)) {
      index += 2;
    } else {
      index += 1;
    }
  }
  return index;
}

function literalExpressionScript(value: string): string | null {
  const match = /^\$\{\{\s*['"]?([A-Za-z0-9:_-]+)['"]?\s*\}\}$/.exec(value);
  return match?.[1] ?? null;
}

function packageScriptCall(tokens: string[]): ScriptCall | null {
  const manager = tokens[0];
  if (manager === undefined || !PACKAGE_MANAGERS.has(manager)) return null;
  if (hasAnotherPackageFlag(tokens)) return null;
  let index = consumePackageFlags(tokens, 1);
  if (tokens[index] === "run" || tokens[index] === "run-script") {
    index = consumePackageFlags(tokens, index + 1);
  }
  const word = tokens[index] ?? "";
  let script = "";
  let dynamic = false;
  if (word === "test" || word === "t") script = "test";
  else if (/^[A-Za-z0-9:_-]+$/.test(word)) {
    if (
      !PACKAGE_READ_COMMANDS.has(word) &&
      !["exec", "dlx", "publish", "pack", "start", "ci"].includes(word)
    )
      script = word;
  } else if (word.includes("${{")) {
    const literal = literalExpressionScript(word);
    if (literal !== null) script = literal;
    else {
      script = word;
      dynamic = true;
    }
  }
  if (script === "") return null;
  index += 1;
  let args = tokens.slice(index);
  if (manager === "npm") {
    const separator = args.indexOf("--");
    args = separator >= 0 ? args.slice(separator + 1) : [];
  } else if (args[0] === "--") {
    args = args.slice(1);
  }
  return { script, args, dynamic };
}

function directJest(tokens: string[]): string | null {
  const first = tokens[0] ?? "";
  if (NON_JEST_COMMANDS.has(first)) return null;
  if (PACKAGE_MANAGERS.has(first) && PACKAGE_READ_COMMANDS.has(tokens[1] ?? ""))
    return null;
  const meaningful = tokens.filter((token) => token !== "--");
  const found = meaningful.some(
    (token) =>
      token === "jest" || token.endsWith("/jest") || token.endsWith("/jest.js"),
  );
  return found ? meaningful.join(" ") : null;
}

function directJestConfig(tokens: string[]): string | null {
  let config: string | null = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if ((token === "--config" || token === "-c") && index + 1 < tokens.length) {
      config = tokens[index + 1] ?? "";
      index += 1;
    } else if (token.startsWith("--config=")) {
      config = token.slice("--config=".length);
    }
  }
  return config;
}

function normalizeJestConfigFile(value: string): string {
  let normalized = path.posix.normalize(value);
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  return normalized;
}

function keptCoexistConfig(
  tokens: string[],
  coexist: JestCoexistMigration | undefined,
): boolean {
  const config = directJestConfig(tokens);
  return (
    config !== null &&
    coexist !== undefined &&
    normalizeJestConfigFile(config) ===
      normalizeJestConfigFile(coexist.secondaryConfig)
  );
}

function uncheckedArgument(argument: string): boolean {
  return argument.includes("$") || argument.includes("`");
}

function badArgument(
  args: string[],
  options?: { coveragePlanned?: boolean },
): { kind: "flag" | "unchecked"; value: string } | null {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? "";
    if (uncheckedArgument(argument))
      return { kind: "unchecked", value: argument };
    if (!argument.startsWith("-")) continue;
    if (
      ACCEPTED_FLAGS.has(argument) ||
      (options?.coveragePlanned === true && argument === "--coverage") ||
      /^--maxWorkers=\d+$/.test(argument) ||
      /^--testTimeout=\d+$/.test(argument) ||
      /^--testNamePattern=.*$/.test(argument)
    ) {
      continue;
    }
    if (
      ["-t", "--maxWorkers", "--testTimeout", "--testNamePattern"].includes(
        argument,
      )
    ) {
      index += 1;
      continue;
    }
    return { kind: "flag", value: argument };
  }
  return null;
}

export type WorkflowRewrite = {
  file: string;
  line: number;
  before: string;
  after: string;
  coverage: boolean;
};

interface LocatedWorkflowRewrite extends WorkflowRewrite {
  beforeRun: string;
  afterRun: string;
  jobName: string;
  stepIndex: number;
}

interface SplitTextLines {
  lines: string[];
  endings: string[];
}

interface ParsedWorkflowRunLine {
  index: number;
  innerStart: number;
  innerEnd: number;
  value: string;
}

const WORKFLOW_JEST_COMMANDS = [
  {
    tokens: ["npx", "jest"],
    replacement: ["npx", "vitest", "run"],
  },
  { tokens: ["jest"], replacement: ["vitest", "run"] },
  {
    tokens: ["./node_modules/.bin/jest"],
    replacement: ["./node_modules/.bin/vitest", "run"],
  },
  {
    tokens: ["node_modules/.bin/jest"],
    replacement: ["node_modules/.bin/vitest", "run"],
  },
] as const;
const WORKFLOW_JEST_FLAGS = new Set([
  "--coverage",
  "--coverage=false",
  "--ci",
  "--silent",
  "--passWithNoTests",
]);
const PACKAGE_TEST_JEST_SCRIPT =
  /^\s*(?:cross-env\s+)?(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:npx\s+)?jest(?:\s|$)/;
const PACKAGE_TEST_PREFIXES = [
  { tokens: ["npm", "run", "test", "--"], npm: true },
  { tokens: ["yarn", "run", "test"], npm: false },
  { tokens: ["pnpm", "run", "test"], npm: false },
  { tokens: ["pnpm", "test", "--"], npm: false },
  { tokens: ["npm", "test", "--"], npm: true },
  { tokens: ["yarn", "test"], npm: false },
  { tokens: ["pnpm", "test"], npm: false },
] as const;
const PACKAGE_TEST_FLAGS = new Set([
  "--runInBand",
  "-i",
  "--ci",
  "--coverage",
  "--silent",
  "--passWithNoTests",
]);

function splitTextLines(text: string): SplitTextLines {
  const lines: string[] = [];
  const endings: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (character !== "\n" && character !== "\r") continue;
    const end = index;
    let next = index + 1;
    let ending = character;
    if (character === "\r" && text[index + 1] === "\n") {
      ending = "\r\n";
      next = index + 2;
    }
    lines.push(text.slice(start, end));
    endings.push(ending);
    start = next;
    index = next - 1;
  }
  if (start < text.length) {
    lines.push(text.slice(start));
    endings.push("");
  }
  return { lines, endings };
}

function joinTextLines(lines: string[], endings: string[]): string {
  return lines.map((line, index) => line + (endings[index] ?? "")).join("");
}

function scalarStringValue(source: string): string | null {
  let document: unknown;
  try {
    document = parse(`x: ${source}`);
  } catch {
    return null;
  }
  const value = asObject(document)?.x;
  return typeof value === "string" ? value : null;
}

function parseWorkflowRunLine(
  line: string,
  index: number,
): ParsedWorkflowRunLine | null {
  const prefix = /^[ ]*(?:- )?run: /.exec(line)?.[0];
  if (prefix === undefined) return null;
  const rest = line.slice(prefix.length);
  if (rest === "") return null;
  const first = rest[0] ?? "";
  if (first === " " || first === "\t" || first === "&" || first === "!")
    return null;
  let scalarSource = "";
  let innerStart = prefix.length;
  let innerEnd = prefix.length;
  if (first === "'" || first === '"') {
    let close = -1;
    if (first === "'") {
      for (let indexInRest = 1; indexInRest < rest.length; indexInRest += 1) {
        if (rest[indexInRest] !== "'") continue;
        if (rest[indexInRest + 1] === "'") {
          indexInRest += 1;
          continue;
        }
        close = indexInRest;
        break;
      }
    } else {
      let escaped = false;
      for (let indexInRest = 1; indexInRest < rest.length; indexInRest += 1) {
        const character = rest[indexInRest] ?? "";
        if (escaped) {
          escaped = false;
          continue;
        }
        if (character === "\\") {
          escaped = true;
          continue;
        }
        if (character === '"') {
          close = indexInRest;
          break;
        }
      }
    }
    if (close < 0) return null;
    const remainder = rest.slice(close + 1);
    if (remainder !== "" && !/^ #.*$/.test(remainder)) return null;
    scalarSource = rest.slice(0, close + 1);
    innerStart = prefix.length + 1;
    innerEnd = prefix.length + close;
  } else {
    let hashIndex = -1;
    for (let indexInRest = 0; indexInRest < rest.length; indexInRest += 1) {
      if (rest[indexInRest] !== "#") continue;
      if (indexInRest === 0 || /[ \t]/.test(rest[indexInRest - 1] ?? "")) {
        hashIndex = indexInRest;
        break;
      }
    }
    let scalarEnd = rest.length;
    if (hashIndex >= 0) {
      const beforeHash = rest[hashIndex - 1] ?? "";
      const beforeSpace = rest[hashIndex - 2] ?? "";
      if (
        hashIndex === 0 ||
        beforeHash !== " " ||
        beforeSpace === " " ||
        beforeSpace === "\t"
      )
        return null;
      scalarEnd = hashIndex - 1;
    }
    scalarSource = rest.slice(0, scalarEnd);
    if (scalarSource === "" || /[ \t]$/.test(scalarSource)) return null;
    innerEnd = prefix.length + scalarSource.length;
  }
  const value = scalarStringValue(scalarSource);
  if (value === null) return null;
  return { index, innerStart, innerEnd, value };
}

function rewritePackageTestRun(
  tokens: string[],
): { afterRun: string; coverage: boolean } | null {
  for (const prefix of PACKAGE_TEST_PREFIXES) {
    if (tokens.length < prefix.tokens.length) continue;
    if (!prefix.tokens.every((token, index) => tokens[index] === token))
      continue;
    const flags = tokens.slice(prefix.tokens.length);
    const seen = new Set<string>();
    let valid = true;
    let changed = false;
    for (const flag of flags) {
      if (!PACKAGE_TEST_FLAGS.has(flag) || seen.has(flag)) {
        valid = false;
        break;
      }
      seen.add(flag);
      if (flag === "--runInBand" || flag === "-i" || flag === "--ci")
        changed = true;
    }
    if (!valid || !changed) return null;
    const kept = flags.filter(
      (flag) => flag !== "--ci" && flag !== "--runInBand" && flag !== "-i",
    );
    const prefixTokens =
      prefix.npm && kept.length === 0
        ? prefix.tokens.slice(0, -1)
        : prefix.tokens;
    return {
      afterRun: [...prefixTokens, ...kept].join(" "),
      coverage: flags.includes("--coverage"),
    };
  }
  return null;
}

function rewriteWorkflowRun(
  run: string,
  packageTestIsJest: boolean,
): { afterRun: string; coverage: boolean } | null {
  if (run.includes("\n") || run.includes("\r") || run.includes("${{"))
    return null;
  const trimmed = run.trim();
  if (trimmed === "") return null;
  const tokens = trimmed.split(/\s+/);
  for (const command of WORKFLOW_JEST_COMMANDS) {
    if (tokens.length < command.tokens.length) continue;
    if (!command.tokens.every((token, index) => tokens[index] === token))
      continue;
    const flags = tokens.slice(command.tokens.length);
    const seen = new Set<string>();
    let valid = true;
    for (const flag of flags) {
      if (!WORKFLOW_JEST_FLAGS.has(flag) || seen.has(flag)) {
        valid = false;
        break;
      }
      seen.add(flag);
    }
    if (!valid) return null;
    const kept = flags.filter((flag) => flag !== "--ci");
    return {
      afterRun: [...command.replacement, ...kept].join(" "),
      coverage: flags.includes("--coverage"),
    };
  }
  if (packageTestIsJest) return rewritePackageTestRun(tokens);
  return null;
}

function exactPackageScriptName(run: string): string | null {
  const commands = commandsFromText(run);
  if (commands.length !== 1) return null;
  const tokens = commands[0]?.tokens ?? [];
  const manager = tokens[0];
  if (manager === "npm" && tokens[1] === "run")
    return tokens.length === 3 ? (tokens[2] ?? null) : null;
  if (manager === "npm" && tokens[1] === "test")
    return tokens.length === 2 ? "test" : null;
  if ((manager === "pnpm" || manager === "yarn") && tokens[1] === "run")
    return tokens.length === 3 ? (tokens[2] ?? null) : null;
  if (manager === "pnpm" || manager === "yarn")
    return tokens.length === 2 ? (tokens[1] ?? null) : null;
  return null;
}

export async function detectCiBuildStepsBeforeTest(
  repoRoot: string,
  packageJsonText: string,
  testScript: string,
  options: { readonly runPretestBuild: boolean },
): Promise<string[]> {
  if (!options.runPretestBuild) return [];
  const pkg = asObject(JSON.parse(packageJsonText));
  const scripts = pkg === null ? null : asObject(pkg.scripts);
  const names = new Set(
    Object.keys(scripts ?? {}).filter((name) =>
      /^(?:build|compile|generate|codegen)(?::.*)?$/.test(name),
    ),
  );
  const found: string[] = [];
  for (const file of await workflowRewriteFiles(repoRoot)) {
    let document: unknown;
    try {
      document = parse(await readFile(path.join(repoRoot, file), "utf8"));
    } catch {
      continue;
    }
    const root = asObject(document);
    const jobs = root === null ? null : asObject(root.jobs);
    for (const jobValue of Object.values(jobs ?? {})) {
      const job = asObject(jobValue);
      if (job === null) continue;
      const defaults = asObject(job.defaults);
      const runDefaults = defaults === null ? null : asObject(defaults.run);
      const jobWorkingDirectory = runDefaults?.["working-directory"];
      const steps = Array.isArray(job.steps) ? job.steps : [];
      const pending: { script: string; workingDirectory: unknown }[] = [];
      for (const stepValue of steps) {
        const step = asObject(stepValue);
        if (step === null || typeof step.run !== "string") continue;
        const script = exactPackageScriptName(step.run);
        if (script === null) continue;
        const workingDirectory =
          step["working-directory"] ?? jobWorkingDirectory;
        if (script === testScript) {
          for (const candidate of pending) {
            if (
              candidate.workingDirectory === workingDirectory &&
              !found.includes(candidate.script)
            )
              found.push(candidate.script);
          }
          break;
        }
        if (names.has(script)) pending.push({ script, workingDirectory });
      }
    }
  }
  return found;
}

async function workflowRewriteFiles(repoRoot: string): Promise<string[]> {
  const directory = path.join(repoRoot, ".github", "workflows");
  try {
    return (await readdir(directory))
      .filter((name) => /\.ya?ml$/.test(name))
      .sort()
      .map((name) => `.github/workflows/${name}`);
  } catch {
    return [];
  }
}

interface WorkflowRunValue {
  value: string;
  jobName: string;
  stepIndex: number;
}

function collectWorkflowRunValues(document: unknown): WorkflowRunValue[] {
  const root = asObject(document);
  if (root === null) return [];
  const jobs = asObject(root.jobs);
  const values: WorkflowRunValue[] = [];
  for (const [jobName, jobValue] of Object.entries(jobs ?? {})) {
    const job = asObject(jobValue);
    if (job === null) continue;
    const steps = Array.isArray(job.steps) ? job.steps : [];
    for (const [stepIndex, stepValue] of steps.entries()) {
      const step = asObject(stepValue);
      if (step !== null && typeof step.run === "string") {
        values.push({ value: step.run, jobName, stepIndex });
      }
    }
  }
  return values;
}

function stepRunValue(
  document: unknown,
  jobName: string,
  stepIndex: number,
): unknown {
  const root = asObject(document);
  const jobs = asObject(root?.jobs);
  if (jobs === null || !Object.hasOwn(jobs, jobName)) return undefined;
  const job = asObject(jobs[jobName]);
  const steps = job?.steps;
  if (!Array.isArray(steps)) return undefined;
  return asObject(steps[stepIndex])?.run;
}

function writeStepRunValue(
  document: unknown,
  jobName: string,
  stepIndex: number,
  replacement: string,
): boolean {
  const root = asObject(document);
  const jobs = asObject(root?.jobs);
  if (jobs === null || !Object.hasOwn(jobs, jobName)) return false;
  const job = asObject(jobs[jobName]);
  const steps = job?.steps;
  if (!Array.isArray(steps)) return false;
  const step = asObject(steps[stepIndex]);
  if (step === null || typeof step.run !== "string") return false;
  step.run = replacement;
  return true;
}

function stepKey(jobName: string, stepIndex: number): string {
  return JSON.stringify([jobName, stepIndex]);
}

function stepRunChangesMatch(
  beforeDocument: unknown,
  afterDocument: unknown,
  rewrites: readonly LocatedWorkflowRewrite[],
): boolean {
  const beforeRuns = collectWorkflowRunValues(beforeDocument);
  const afterRuns = collectWorkflowRunValues(afterDocument);
  if (beforeRuns.length !== afterRuns.length) return false;
  const beforeByPath = new Map(
    beforeRuns.map((run) => [stepKey(run.jobName, run.stepIndex), run.value]),
  );
  const afterByPath = new Map(
    afterRuns.map((run) => [stepKey(run.jobName, run.stepIndex), run.value]),
  );
  if (beforeByPath.size !== afterByPath.size) return false;
  const expected = new Map<string, Map<string, number>>();
  for (const rewrite of rewrites) {
    const pathKey = stepKey(rewrite.jobName, rewrite.stepIndex);
    const pairKey = JSON.stringify([rewrite.beforeRun, rewrite.afterRun]);
    const pairs = expected.get(pathKey) ?? new Map<string, number>();
    pairs.set(pairKey, (pairs.get(pairKey) ?? 0) + 1);
    expected.set(pathKey, pairs);
  }
  let consumed = 0;
  const consume = (pathKey: string, pairKey: string): boolean => {
    const pairs = expected.get(pathKey);
    const count = pairs?.get(pairKey) ?? 0;
    if (pairs === undefined || count === 0) return false;
    if (count === 1) pairs.delete(pairKey);
    else pairs.set(pairKey, count - 1);
    if (pairs.size === 0) expected.delete(pathKey);
    consumed += 1;
    return true;
  };
  for (const [pathKey, beforeRun] of beforeByPath) {
    if (!afterByPath.has(pathKey)) return false;
    const afterRun = afterByPath.get(pathKey) ?? "";
    if (beforeRun === afterRun) continue;
    if (!consume(pathKey, JSON.stringify([beforeRun, afterRun]))) return false;
  }
  return consumed === rewrites.length && expected.size === 0;
}

function validWorkflowFileRewrites(
  text: string,
  rewrites: readonly LocatedWorkflowRewrite[],
): boolean {
  if (rewrites.length === 0) return false;
  const split = splitTextLines(text);
  const changedLines = [...split.lines];
  const occupied = new Set<number>();
  for (const rewrite of rewrites) {
    const index = rewrite.line - 1;
    if (occupied.has(index) || changedLines[index] !== rewrite.before)
      return false;
    occupied.add(index);
    changedLines[index] = rewrite.after;
  }
  let beforeDocument: unknown;
  let afterDocument: unknown;
  try {
    beforeDocument = parse(text);
    afterDocument = parse(joinTextLines(changedLines, split.endings));
  } catch {
    return false;
  }
  if (!stepRunChangesMatch(beforeDocument, afterDocument, rewrites))
    return false;
  for (const rewrite of rewrites) {
    const beforeValue = stepRunValue(
      beforeDocument,
      rewrite.jobName,
      rewrite.stepIndex,
    );
    const afterValue = stepRunValue(
      afterDocument,
      rewrite.jobName,
      rewrite.stepIndex,
    );
    if (
      beforeValue !== rewrite.beforeRun ||
      afterValue !== rewrite.afterRun ||
      !writeStepRunValue(
        afterDocument,
        rewrite.jobName,
        rewrite.stepIndex,
        rewrite.beforeRun,
      )
    )
      return false;
  }
  return isDeepStrictEqual(beforeDocument, afterDocument);
}

export async function workflowJestRewrites(
  repoRoot: string,
): Promise<WorkflowRewrite[]> {
  const packageText = await readFile(
    path.join(repoRoot, "package.json"),
    "utf8",
  ).catch(() => "{}");
  const packageTestIsJest = PACKAGE_TEST_JEST_SCRIPT.test(
    readScripts(packageText).test ?? "",
  );
  const rewrites: LocatedWorkflowRewrite[] = [];
  for (const file of await workflowRewriteFiles(repoRoot)) {
    let text: string;
    let document: unknown;
    try {
      text = await readFile(path.join(repoRoot, ...file.split("/")), "utf8");
      document = parse(text);
    } catch {
      continue;
    }
    const runValues = collectWorkflowRunValues(document);
    if (runValues.length === 0) continue;
    const split = splitTextLines(text);
    const parsedLines = split.lines
      .map((line, index) => parseWorkflowRunLine(line, index))
      .filter((line): line is ParsedWorkflowRunLine => line !== null);
    const fileRewrites: LocatedWorkflowRewrite[] = [];
    const occupiedLines = new Set<number>();
    for (const runValue of runValues) {
      const replacement = rewriteWorkflowRun(runValue.value, packageTestIsJest);
      if (replacement === null) continue;
      const matches = parsedLines.filter(
        (line) => line.value === runValue.value,
      );
      if (matches.length !== 1) continue;
      const match = matches[0];
      if (match === undefined || occupiedLines.has(match.index)) continue;
      const before = split.lines[match.index];
      if (before === undefined) continue;
      occupiedLines.add(match.index);
      const after = `${before.slice(0, match.innerStart)}${replacement.afterRun}${before.slice(match.innerEnd)}`;
      fileRewrites.push({
        file,
        line: match.index + 1,
        before,
        after,
        coverage: replacement.coverage,
        beforeRun: runValue.value,
        afterRun: replacement.afterRun,
        jobName: runValue.jobName,
        stepIndex: runValue.stepIndex,
      });
    }
    if (validWorkflowFileRewrites(text, fileRewrites))
      rewrites.push(...fileRewrites);
  }
  return rewrites
    .map((rewrite) => ({
      file: rewrite.file,
      line: rewrite.line,
      before: rewrite.before,
      after: rewrite.after,
      coverage: rewrite.coverage,
    }))
    .sort((left, right) =>
      left.file === right.file
        ? left.line - right.line
        : left.file.localeCompare(right.file),
    );
}

function workflowRewritePath(repoRoot: string, file: string): string {
  const parts = file.split("/");
  if (
    file === "" ||
    path.isAbsolute(file) ||
    file.includes("\\") ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Refusal(
      "out-of-scope",
      `workflow rewrite path is outside the repository: ${file}`,
    );
  }
  return path.join(repoRoot, ...parts);
}

export async function applyWorkflowRewrites(
  repoRoot: string,
  rewrites: readonly WorkflowRewrite[],
): Promise<void> {
  const byFile = new Map<string, WorkflowRewrite[]>();
  for (const rewrite of rewrites) {
    const existing = byFile.get(rewrite.file) ?? [];
    existing.push(rewrite);
    byFile.set(rewrite.file, existing);
  }
  const prepared: { filePath: string; text: string }[] = [];
  for (const [file, fileRewrites] of byFile) {
    const filePath = workflowRewritePath(repoRoot, file);
    const text = await readFile(filePath, "utf8");
    const split = splitTextLines(text);
    const changedLines = [...split.lines];
    const occupied = new Set<number>();
    for (const rewrite of [...fileRewrites].sort(
      (left, right) => left.line - right.line,
    )) {
      const index = rewrite.line - 1;
      if (occupied.has(index) || split.lines[index] !== rewrite.before) {
        throw new Refusal(
          "dirty-worktree",
          `workflow rewrite refused at ${file}:${String(rewrite.line)} because the line changed`,
        );
      }
      occupied.add(index);
      changedLines[index] = rewrite.after;
    }
    prepared.push({
      filePath,
      text: joinTextLines(changedLines, split.endings),
    });
  }
  for (const file of prepared)
    await writeFile(file.filePath, file.text, "utf8");
}

// migratedScript is the npm script holding the Jest command when the test
// script dispatches to it (is-ci); the migration rewrites that script too.
export async function findCiProblems(
  repoRoot: string,
  migratedScript?: string,
  options?: {
    coveragePlanned?: boolean;
    jestCoexist?: JestCoexistMigration;
  },
): Promise<CiProblem[]> {
  const scripts = readScripts(
    await readFile(path.join(repoRoot, "package.json"), "utf8").catch(
      () => "{}",
    ),
  );
  const rows = new Map<string, CiProblem>();
  const addRow = (file: string, reason: string, flag?: string): void => {
    rows.set(
      `${file}\0${reason}`,
      flag === undefined ? { file, reason } : { file, reason, flag },
    );
  };
  const uncheckedRow = (file: string): void => {
    addRow(
      file,
      `Halted: Workflow ${file} passes an argument that can't be checked to test script.`,
    );
  };

  const inspectCommand = (
    file: string,
    command: ShellCommand,
    inheritedArgs: string[],
    chain: string[],
    containingScript: string | null,
    depth: number,
    seen: Set<string>,
  ): void => {
    if (depth > 5) {
      uncheckedRow(file);
      return;
    }
    // A command whose own first word only reads or prints text is never a
    // test invocation, however much its arguments look like one.
    const firstWord =
      command.tokens.find((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) ??
      "";
    const reading = NON_JEST_COMMANDS.has(firstWord) || firstWord === "git";
    const jestCommand = reading ? null : directJest(command.tokens);
    if (
      jestCommand !== null &&
      !keptCoexistConfig(command.tokens, options?.jestCoexist) &&
      (containingScript === null ||
        !migrationRewrites(containingScript, scripts, migratedScript))
    ) {
      addRow(
        file,
        `Halted: Workflow ${file} runs Jest directly (${jestCommand}), which this migration removes.`,
      );
    }
    // Wrappers (sudo, timeout, xvfb-run, nyc, exec, ...) can't be listed:
    // the command starts at the first token that is a package manager
    // followed by a script call, wherever it stands.
    let call: ScriptCall | null = null;
    if (!reading) {
      for (let index = 0; index < command.tokens.length; index += 1) {
        if (!PACKAGE_MANAGERS.has(command.tokens[index] ?? "")) continue;
        const parsed = packageScriptCall(command.tokens.slice(index));
        if (parsed !== null) {
          call = parsed;
          break;
        }
      }
    }
    // Commands nested in quoted arguments (`bash -c "...", concurrently) or
    // in command substitutions are commands too. Substitutions run whatever
    // the outer command is; plain quoted text is not read inside commands
    // that only read or print.
    const nestedSources = [...command.substitutions];
    if (!reading) nestedSources.push(...command.whitespaceTokens);
    for (const source of nestedSources) {
      for (const child of commandsFromText(source)) {
        inspectCommand(
          file,
          child,
          [],
          chain,
          containingScript,
          depth + 1,
          seen,
        );
      }
    }
    if (call === null) return;

    const invokeScript = (scriptName: string): void => {
      const key = `${scriptName}\0${containingScript ?? ""}`;
      if (seen.has(key)) return;
      const nextSeen = new Set([...seen, key]);
      const nextChain = chain.length > 0 ? chain : [scriptName];
      const passedArgs = [...call.args, ...inheritedArgs];
      if (
        (scriptName === "test" ||
          migrationRewrites(scriptName, scripts, migratedScript)) &&
        scripts[scriptName] !== undefined
      ) {
        const bad = badArgument(passedArgs, options);
        if (bad !== null) {
          if (bad.kind === "unchecked") uncheckedRow(file);
          else {
            const through =
              chain.length > 0 ? ` through script "${chain[0] ?? ""}"` : "";
            addRow(
              file,
              `Halted: Workflow ${file} passes Jest-specific flag ${bad.value}${through} to test script.`,
              bad.value,
            );
          }
        }
      }
      const lifecycleNames = [
        `pre${scriptName}`,
        scriptName,
        `post${scriptName}`,
      ].filter((name) => scripts[name] !== undefined);
      for (const lifecycleName of lifecycleNames) {
        const nested = commandsFromText(scripts[lifecycleName] ?? "");
        nested.forEach((child, childIndex) => {
          inspectCommand(
            file,
            child,
            childIndex === nested.length - 1 ? passedArgs : [],
            nextChain,
            lifecycleName,
            depth + 1,
            nextSeen,
          );
        });
      }
    };

    if (call.dynamic) {
      for (const scriptName of Object.keys(scripts)) invokeScript(scriptName);
    } else {
      invokeScript(call.script);
    }
  };

  const inspectRun = (
    file: string,
    source: string,
    matrix: YamlObject | null,
  ): void => {
    // `run: ${{ matrix.x }}` as the whole command: every literal value of
    // that key in the job's matrix (include rows too) is a command. A value
    // that can't be read, a missing key or another expression can't be
    // checked.
    const wholeExpression =
      /^\s*\$\{\{\s*matrix\.([A-Za-z0-9_.-]+)\s*\}\}\s*$/.exec(source);
    if (wholeExpression !== null) {
      const key = wholeExpression[1] ?? "";
      const values: string[] = [];
      let unreadable = false;
      const collect = (value: unknown): void => {
        if (typeof value === "string" && !value.includes("${{"))
          values.push(value);
        else unreadable = true;
      };
      const base = matrix?.[key];
      if (Array.isArray(base)) for (const item of base) collect(item);
      const include = matrix?.include;
      if (Array.isArray(include)) {
        for (const includeRow of include) {
          const rowObject = asObject(includeRow);
          if (rowObject !== null && key in rowObject) collect(rowObject[key]);
        }
      }
      if (values.length === 0) unreadable = true;
      if (unreadable) uncheckedRow(file);
      for (const value of values) inspectRun(file, value, matrix);
      return;
    }
    for (const command of commandsFromText(source)) {
      inspectCommand(file, command, [], [], null, 0, new Set());
    }
  };

  async function workflowFiles(): Promise<string[]> {
    const directory = path.join(repoRoot, ".github", "workflows");
    try {
      return (await readdir(directory))
        .filter((name) => /\.ya?ml$/.test(name))
        .sort()
        .map((name) => `.github/workflows/${name}`);
    } catch {
      return [];
    }
  }

  async function actionFiles(
    directory: string,
    relative: string,
  ): Promise<string[]> {
    let files: string[] = [];
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return files;
    }
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      const relativePath = `${relative}/${entry.name}`;
      if (entry.isDirectory())
        files = [...files, ...(await actionFiles(fullPath, relativePath))];
      else if (/^action\.ya?ml$/.test(entry.name)) files.push(relativePath);
    }
    return files;
  }

  const files = [
    ...(await workflowFiles()),
    ...(await actionFiles(
      path.join(repoRoot, ".github", "actions"),
      ".github/actions",
    )),
  ];
  for (const file of files) {
    let document: unknown;
    try {
      document = parse(await readFile(path.join(repoRoot, file), "utf8"));
    } catch {
      addRow(
        file,
        `Halted: Workflow ${file} can't be read, so its test commands can't be checked.`,
      );
      continue;
    }
    const root = asObject(document);
    if (root === null) continue;
    const workflowDefault = stringValue(
      asObject(asObject(root.defaults)?.run)?.["working-directory"],
    );
    const jobs = asObject(root.jobs);
    for (const jobValue of Object.values(jobs ?? {})) {
      const job = asObject(jobValue);
      if (job === null) continue;
      const jobDefault =
        stringValue(
          asObject(asObject(job.defaults)?.run)?.["working-directory"],
        ) || workflowDefault;
      const matrix = asObject(asObject(job.strategy)?.matrix);
      for (const stepValue of Array.isArray(job.steps) ? job.steps : []) {
        const step = asObject(stepValue);
        if (step === null) continue;
        const workingDirectory =
          stringValue(step["working-directory"]) || jobDefault;
        if (!isRootDirectory(workingDirectory)) continue;
        if (typeof step.run === "string") inspectRun(file, step.run, matrix);
        const uses = stringValue(step.uses);
        if (uses.toLowerCase().includes("jest")) {
          addRow(
            file,
            `Halted: Workflow ${file} runs Jest directly (${uses}), which this migration removes.`,
          );
        }
        const withValues = asObject(step.with);
        for (const key of ["command", "run", "script", "cmd", "test-script"]) {
          const value = withValues?.[key];
          if (typeof value === "string") inspectRun(file, value, matrix);
        }
      }
    }
    const runs = asObject(root.runs);
    for (const stepValue of Array.isArray(runs?.steps)
      ? (runs.steps as unknown[])
      : []) {
      const step = asObject(stepValue);
      if (step === null) continue;
      if (!isRootDirectory(step["working-directory"])) continue;
      if (typeof step.run === "string") inspectRun(file, step.run, null);
      const uses = stringValue(step.uses);
      if (uses.toLowerCase().includes("jest")) {
        addRow(
          file,
          `Halted: Workflow ${file} runs Jest directly (${uses}), which this migration removes.`,
        );
      }
      const withValues = asObject(step.with);
      for (const key of ["command", "run", "script", "cmd", "test-script"]) {
        const value = withValues?.[key];
        if (typeof value === "string") inspectRun(file, value, null);
      }
    }
  }
  return [...rows.values()].sort((left, right) =>
    left.file === right.file
      ? left.reason.localeCompare(right.reason)
      : left.file.localeCompare(right.file),
  );
}
