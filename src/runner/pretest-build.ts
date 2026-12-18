import type {
  Exec,
  ExecResult,
  RefusalReason,
  RunEnv,
} from "../contracts/index.js";
import { Refusal } from "../contracts/index.js";
import { gitArgs, gitEnv, sanitizePublicText } from "../security/index.js";

import type {
  PackageManager,
  PackageManagerCommand,
} from "./package-manager.js";
import { runPackageScriptCommand } from "./package-manager.js";
import { PARALLEL_BLITZ_VERSION } from "./version.js";

export const PRETEST_BUILD_TIMEOUT_MS = 5 * 60 * 1000;
const GIT_TIMEOUT_MS = 30_000;
const DIRTY_PATH_LIMIT = 10;

export interface PretestBuildStep {
  readonly script: string;
  readonly source: "hook" | "chained" | "ci";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageScripts(packageJsonText: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(packageJsonText);
    if (!isRecord(parsed) || !isRecord(parsed["scripts"])) return {};
    const scripts: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed["scripts"])) {
      if (typeof value === "string") scripts[name] = value;
    }
    return scripts;
  } catch {
    return {};
  }
}

function splitAndChain(source: string): string[] | null {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  const finish = (): boolean => {
    if (current.trim() === "") return false;
    segments.push(current);
    current = "";
    return true;
  };

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? "";
    const next = source[index + 1] ?? "";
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
    if (quote !== null) {
      if (
        quote === '"' &&
        (character === "`" || (character === "$" && next === "("))
      ) {
        return null;
      }
      current += character;
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      current += character;
      continue;
    }
    if (character === "$" && next === "(") return null;
    if (
      character === "`" ||
      character === "(" ||
      character === ")" ||
      character === ";" ||
      character === "|" ||
      character === "\n" ||
      character === "\r"
    ) {
      return null;
    }
    if (character === "&") {
      if (next !== "&") return null;
      if (!finish()) return null;
      index += 1;
      continue;
    }
    current += character;
  }
  if (escaped || quote !== null) return null;
  return finish() ? segments : null;
}

function lexShellCommand(command: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  let escaped = false;
  const finish = (): void => {
    if (!inWord) return;
    tokens.push(current);
    current = "";
    inWord = false;
  };

  for (let index = 0; index < command.length; index += 1) {
    const character = command[index] ?? "";
    const next = command[index + 1] ?? "";
    if (escaped) {
      if (character !== "\n") current += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      if (
        quote === '"' &&
        next !== '"' &&
        next !== "\\" &&
        next !== "$" &&
        next !== "`" &&
        next !== "\n"
      ) {
        current += character;
        inWord = true;
        continue;
      }
      escaped = true;
      inWord = true;
      continue;
    }
    if (quote === "'") {
      if (character === "'") quote = null;
      else current += character;
      continue;
    }
    if (quote === '"') {
      if (character === '"') quote = null;
      else current += character;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      inWord = true;
      continue;
    }
    if (/\s/.test(character)) {
      finish();
      continue;
    }
    current += character;
    inWord = true;
  }
  if (escaped || quote !== null) return null;
  finish();
  return tokens;
}

function meaningfulWords(tokens: readonly string[]): string[] {
  const first = tokens.findIndex(
    (token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token),
  );
  return first < 0 ? [] : tokens.slice(first);
}

function packageScriptInvocation(command: string): string | null {
  const lexed = lexShellCommand(command);
  if (lexed === null) return null;
  const words = meaningfulWords(lexed).filter(
    (token) => token !== "--silent" && token !== "-s",
  );
  const manager = words[0];
  if (manager !== "npm" && manager !== "pnpm" && manager !== "yarn") {
    return null;
  }
  if (words[1] === "run") return words[2] ?? null;
  if (manager === "npm") return words[1] === "test" ? "test" : null;
  const target = words[1];
  return target !== undefined && !target.startsWith("-") ? target : null;
}

function chainedScriptNames(
  scriptText: string,
  scripts: Readonly<Record<string, string>>,
  testScript: string,
): string[] {
  const segments = splitAndChain(scriptText);
  if (segments === null) return [];
  const invocations = segments.map(packageScriptInvocation);
  const testIndex = invocations.findIndex(
    (target, index) => index > 0 && target === testScript,
  );
  if (testIndex < 0) return [];
  const collected: string[] = [];
  for (let index = 0; index < testIndex; index += 1) {
    const target = invocations[index];
    if (
      target === undefined ||
      target === null ||
      target === testScript ||
      !Object.hasOwn(scripts, target) ||
      collected.includes(target)
    ) {
      continue;
    }
    collected.push(target);
  }
  return collected;
}

export function detectPretestBuildSteps(
  packageJsonText: string,
  testScript: string,
  options: { readonly includeChained: boolean },
): PretestBuildStep[] {
  const scripts = packageScripts(packageJsonText);
  const steps: PretestBuildStep[] = [];
  const seen = new Set<string>();
  const hookName = `pre${testScript}`;
  const hook = scripts[hookName];
  if (typeof hook === "string" && hook.trim() !== "") {
    steps.push({ script: hookName, source: "hook" });
    seen.add(hookName);
  }
  if (!options.includeChained) return steps;

  for (const name of Object.keys(scripts).sort()) {
    if (name === testScript || name === hookName) continue;
    for (const script of chainedScriptNames(
      scripts[name] ?? "",
      scripts,
      testScript,
    )) {
      if (seen.has(script)) continue;
      seen.add(script);
      steps.push({ script, source: "chained" });
    }
  }
  return steps;
}

function outputTail(text: string): string {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line !== "");
  return lines.slice(-8).join("\n");
}

function packageScriptText(
  manager: PackageManager,
  scriptName: string,
): string {
  return `${manager.kind} run ${scriptName}`;
}

export function pretestRefusalReason(
  reason: "pretest-build-failed" | "pretest-build-dirty",
): RefusalReason {
  return reason as RefusalReason;
}

export function pretestBuildFailure(
  commandText: string,
  result: Pick<ExecResult, "code" | "stdout" | "stderr" | "timedOut">,
): Refusal {
  const tail = sanitizePublicText(
    outputTail(result.stderr !== "" ? result.stderr : result.stdout),
    { secretValues: [], maxLength: 160 },
  );
  return new Refusal(
    pretestRefusalReason("pretest-build-failed"),
    `Pre-test build step \`${commandText}\` failed${
      result.timedOut
        ? " after the timeout"
        : ` with exit ${String(result.code)}`
    }${tail === "" ? "" : `:\n${tail}`}`,
  );
}

export function workspaceDependencyBuildDisplay(packageName: string): string {
  return `pnpm --filter ${packageName}^... run --if-present build`;
}

export function workspaceDependencyBuildCommand(
  manager: PackageManager,
  packageName: string,
): PackageManagerCommand {
  if (manager.kind !== "pnpm") {
    throw new Refusal(
      "out-of-scope",
      "workspace dependency builds are only run for pnpm workspaces",
    );
  }
  const build = manager.runScript("build");
  const argv = [...build.argv];
  if (
    argv.length < 2 ||
    argv[argv.length - 2] !== "run" ||
    argv[argv.length - 1] !== "build"
  ) {
    throw new Error(
      "pnpm runScript did not produce the expected build command",
    );
  }
  return {
    argv: [
      ...argv.slice(0, -2),
      "--filter",
      `${packageName}^...`,
      "run",
      "--if-present",
      "build",
    ],
    env: build.env,
  };
}

async function gitStatusPorcelain(
  repoRoot: string,
  exec: Exec,
  env: RunEnv,
): Promise<string> {
  const result = await exec.run({
    argv: ["git", ...gitArgs(["status", "--porcelain"])],
    cwd: repoRoot,
    env: gitEnv(env).env,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  if (result.code !== 0 || result.timedOut) {
    throw new Error(
      `git status --porcelain failed after pre-test build steps: ${(result.stderr || result.stdout).trim()}`,
    );
  }
  return result.stdout;
}

function unquotePorcelainPath(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  try {
    const parsed: unknown = JSON.parse(path);
    return typeof parsed === "string" ? parsed : path;
  } catch {
    return path.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
}

function porcelainPath(row: string): string {
  let value = row.slice(3).trim();
  const renameArrow = value.indexOf(" -> ");
  if (renameArrow >= 0) value = value.slice(renameArrow + 4);
  return unquotePorcelainPath(value);
}

function dirtyRows(output: string): string[] {
  const ownTarball = `parallel-blitz-${PARALLEL_BLITZ_VERSION}.tgz`;
  return output
    .split(/\r?\n/)
    .filter((row) => row !== "")
    .filter((row) => porcelainPath(row) !== ownTarball);
}

function dirtyDetail(rows: readonly string[]): string {
  const paths = rows.map((row) =>
    sanitizePublicText(porcelainPath(row), {
      secretValues: [],
      maxLength: 120,
    }),
  );
  const shown = paths.slice(0, DIRTY_PATH_LIMIT);
  const remaining = paths.length - shown.length;
  const suffix = remaining > 0 ? `, and ${String(remaining)} more` : "";
  return `Pre-test build steps changed the git worktree: ${shown.join(", ")}${suffix}`;
}

export async function runPretestBuildSteps(input: {
  readonly repoRoot: string;
  readonly steps: readonly PretestBuildStep[];
  readonly manager: PackageManager;
  readonly exec: Exec;
  readonly env: RunEnv;
}): Promise<{ executed: string[]; failure: string | null }> {
  if (input.steps.length === 0) return { executed: [], failure: null };
  const executed: string[] = [];
  let failure: string | null = null;
  // A failed step stops the remaining ones (they usually build on it); the
  // migration goes on and the report says which step failed.
  for (const step of input.steps) {
    const command = runPackageScriptCommand(input.manager, step.script);
    const result = await input.exec.run({
      argv: command.argv,
      cwd: input.repoRoot,
      env: { ...input.env.env, ...command.env },
      timeoutMs: PRETEST_BUILD_TIMEOUT_MS,
    });
    const commandText = packageScriptText(input.manager, step.script);
    if (result.code !== 0 || result.timedOut) {
      failure = pretestBuildFailure(commandText, result).detail;
      break;
    }
    executed.push(commandText);
  }

  const status = await gitStatusPorcelain(
    input.repoRoot,
    input.exec,
    input.env,
  );
  const dirty = dirtyRows(status);
  if (dirty.length !== 0) {
    throw new Refusal(
      pretestRefusalReason("pretest-build-dirty"),
      dirtyDetail(dirty),
    );
  }
  return { executed, failure };
}
