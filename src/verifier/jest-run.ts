import { readFile } from "node:fs/promises";
import type {
  Baseline,
  Exec,
  Plan,
  RunEnv,
  TestKey,
  TypeDiagnostic,
} from "../contracts/index.js";
import { Refusal } from "../contracts/index.js";
import {
  asArray,
  asRecord,
  captureTypeDiagnostics,
  normalizeRepoPath,
  repoRelativePath,
  runJsonRunner,
  runnerFailureStructure,
  type RawRun,
} from "./shared.js";
import {
  baselineAssertionRuns,
  behavioralJestArgs,
  envWithPlan,
  type ExtractedTestRows,
  inlineOptionValue,
  optionName,
  parseKey,
} from "./common.js";
import { compareTestMultisets, extractTests } from "./parity.js";

function shellWords(input: string): string[] {
  const out: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of input.matchAll(pattern)) {
    out.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return out;
}

/**
 * Discover the repository's direct Jest invocations without executing its npm
 * scripts. Some single-package repositories keep independent Jest configs and
 * invoke them sequentially (react-content-loader does this); the
 * logical baseline is then the union of those direct invocations. If any direct
 * Jest invocation has no explicit config, the unconfigured invocation is the
 * repository's canonical shape and configs are ignored.
 */
export async function jestConfigInvocations(
  repoRoot: string,
): Promise<readonly (string | null)[]> {
  let scripts: Record<string, unknown>;
  try {
    const pkg = asRecord(
      JSON.parse(await readFile(`${repoRoot}/package.json`, "utf8")),
      "package.json",
    );
    scripts = asRecord(pkg.scripts ?? {}, "package.json scripts");
  } catch {
    return [null];
  }
  const configured = new Set<string>();
  let sawUnconfigured = false;
  for (const value of Object.values(scripts)) {
    if (typeof value !== "string") continue;
    const commandPattern = /(?:^|\s)jest(?=$|[\s;&|])(?:\s+([^;&|]*))?/g;
    for (const match of value.matchAll(commandPattern)) {
      const args = shellWords(match[1] ?? "");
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
      if (config === null) sawUnconfigured = true;
      else configured.add(normalizeRepoPath(config));
    }
  }
  if (configured.size > 0 && !sawUnconfigured) {
    return [...configured].sort();
  }
  return [null];
}

function mergeJestReports(reports: readonly unknown[]): unknown {
  const testResults: unknown[] = [];
  let numTotalTests = 0;
  for (const report of reports) {
    if (report === undefined) return undefined;
    try {
      const root = asRecord(report, "Jest JSON");
      testResults.push(...asArray(root.testResults, "Jest JSON testResults"));
      if (
        typeof root.numTotalTests !== "number" ||
        !Number.isFinite(root.numTotalTests)
      ) {
        return undefined;
      }
      numTotalTests += root.numTotalTests;
    } catch {
      return undefined;
    }
  }
  return { testResults, numTotalTests };
}

function jestRunEnv(plan: Plan, env: RunEnv): RunEnv {
  const planned = envWithPlan(plan, env);
  if (plan.testCommand.jestNodeOptions === undefined) return planned;
  return {
    env: {
      ...planned.env,
      NODE_OPTIONS: plan.testCommand.jestNodeOptions,
    },
  };
}

const VITEST_VALUE_FLAGS = new Set([
  "--maxWorkers",
  "--testTimeout",
  "--hookTimeout",
  "--bail",
  "--retry",
  "--testNamePattern",
  "-t",
  "--maxConcurrency",
]);

const VITEST_BOOLEAN_FLAGS = new Set([
  "--passWithNoTests",
  "--logHeapUsage",
  "--silent",
]);

function readOptionValue(
  args: readonly string[],
  index: number,
): { readonly value: string; readonly consumed: number } {
  const arg = args[index];
  if (arg === undefined) throw new Error("missing option row");
  const inline = inlineOptionValue(arg);
  if (inline !== null) return { value: inline, consumed: 0 };
  const value = args[index + 1];
  if (value === undefined) {
    throw new Refusal(
      "unsupported-test-script",
      `test command flag ${arg} is missing its value`,
    );
  }
  return { value, consumed: 1 };
}

export function mapJestArgsToVitest(
  args: readonly string[],
): readonly string[] {
  const out: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    const name = optionName(arg);
    if (arg === "--runInBand") continue;
    if (arg === "--randomize") {
      out.push("--sequence.shuffle");
      continue;
    }
    if (name === "--seed") {
      const read = readOptionValue(args, index);
      out.push(`--sequence.seed=${read.value}`);
      index += read.consumed;
      continue;
    }
    if (VITEST_VALUE_FLAGS.has(name)) {
      out.push(arg);
      if (inlineOptionValue(arg) === null) {
        const next = args[index + 1];
        if (next === undefined) {
          throw new Refusal(
            "unsupported-test-script",
            `test command flag ${arg} is missing its value`,
          );
        }
        out.push(next);
        index += 1;
      }
      continue;
    }
    if (VITEST_BOOLEAN_FLAGS.has(name) || VITEST_BOOLEAN_FLAGS.has(arg)) {
      out.push(arg);
      continue;
    }
    throw new Refusal(
      "unsupported-test-script",
      `no honest Vitest mapping for Jest test command flag ${arg}`,
    );
  }
  return out;
}

async function runJestOnce(
  repoRoot: string,
  plan: Plan,
  exec: Exec,
  env: RunEnv,
): Promise<RawRun> {
  const configs = await jestConfigInvocations(repoRoot);
  const plannedArgs = behavioralJestArgs(plan.testCommand.jestArgs);
  const effectiveEnv = jestRunEnv(plan, env);
  const pieces: RawRun[] = [];
  for (const config of configs) {
    pieces.push(
      await runJsonRunner({
        repoRoot,
        exec,
        env: effectiveEnv,
        runner: "jest",
        args: [
          ...(config === null ? [] : ["--config", config]),
          ...plannedArgs,
          "--ci",
          "--json",
          "--testLocationInResults",
          "--coverage=false",
        ],
      }),
    );
  }
  const failed = pieces.find((piece) => piece.code !== 0 || piece.timedOut);
  const code = pieces.every((piece) => piece.code === 0 && !piece.timedOut)
    ? 0
    : (failed?.code ?? null);
  return {
    json: pieces.every((piece) => piece.json !== undefined)
      ? mergeJestReports(pieces.map((piece) => piece.json))
      : undefined,
    runtimeMs: pieces.reduce((sum, piece) => sum + piece.runtimeMs, 0),
    code,
    stdout: pieces
      .map((piece) => piece.stdout)
      .filter(Boolean)
      .join("\n"),
    stderr: pieces
      .map((piece) => piece.stderr)
      .filter(Boolean)
      .join("\n"),
    timedOut: pieces.some((piece) => piece.timedOut),
    reportError:
      pieces.find((piece) => piece.json === undefined)?.reportError ?? null,
  };
}

/** Executed assertion counts of each Jest baseline run, for saving with the run state. */
export function baselineAssertionCounts(
  baseline: Baseline,
): readonly ReadonlyMap<TestKey, number>[] | undefined {
  return baselineAssertionRuns.get(baseline);
}

/** Attaches executed assertion counts loaded from a saved run state. */
export function restoreBaselineAssertionCounts(
  baseline: Baseline,
  runs: readonly ReadonlyMap<TestKey, number>[],
): void {
  baselineAssertionRuns.set(baseline, runs);
}

export async function captureBaseline(
  repoRoot: string,
  plan: Plan,
  exec: Exec,
  env: RunEnv,
): Promise<Baseline> {
  const runs: RawRun[] = [];
  const usable: ExtractedTestRows[] = [];
  const problems: string[] = [];
  const notRun = new Set<string>();
  let nonZeroExit: number | null = null;

  // Jest runs three times so that tests with a changing result can be set
  // aside. A red run still counts when its JSON report is complete: tests that
  // already fail under Jest are expected to fail the same way under Vitest.
  for (let index = 0; index < 3; index += 1) {
    const run = await runJestOnce(repoRoot, plan, exec, env);
    runs.push(run);
    if (run.timedOut || run.json === undefined) {
      problems.push(
        `Jest run ${String(index + 1)} produced no report (${runnerFailureStructure(run)})`,
      );
      continue;
    }
    try {
      usable.push(extractTests(repoRoot, run.json));
    } catch (error) {
      problems.push(
        `Jest run ${String(index + 1)} report was incomplete: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    for (const file of filesThatDidNotRun(repoRoot, run.json)) {
      notRun.add(file);
    }
    if (run.code !== 0) nonZeroExit = run.code;
  }

  let tsDiagnostics: readonly TypeDiagnostic[] = [];
  let typecheckUnavailable: string | undefined;
  try {
    tsDiagnostics = (
      await captureTypeDiagnostics(repoRoot, exec, envWithPlan(plan, env))
    ).diagnostics;
  } catch (error) {
    typecheckUnavailable = `TypeScript diagnostics could not be captured before the migration: ${error instanceof Error ? error.message : String(error)}`;
  }
  const runtimesMs = runs.map((run) => run.runtimeMs);
  const typecheck =
    typecheckUnavailable === undefined ? {} : { typecheckUnavailable };

  const first = usable[0];
  if (first === undefined) {
    return {
      tests: new Map(),
      tsDiagnostics,
      runtimesMs,
      unavailable: problems.slice(0, 3).join("; "),
      ...typecheck,
      notes: [
        "Jest produced no usable report, so per-test results were not compared",
      ],
    };
  }

  const flaky = await flakyKeys(repoRoot, usable);
  const failed = [...first.tests]
    .filter(([key, status]) => status === "failed" && !flaky.has(key))
    .map(([key]) => key);
  const notes: string[] = [];
  if (notRun.size > 0) {
    const files = [...notRun].sort();
    notes.push(
      `${String(files.length)} test file${files.length === 1 ? "" : "s"} failed to run under Jest, so ${files.length === 1 ? "its" : "their"} tests were not compared: ${files.slice(0, 5).join(", ")}${files.length > 5 ? `, and ${String(files.length - 5)} more` : ""}`,
    );
  }
  if (failed.length > 0) {
    notes.push(
      `${String(failed.length)} test${failed.length === 1 ? "" : "s"} already failed under Jest; they are expected to fail under Vitest too`,
    );
  }
  if (flaky.size > 0) {
    notes.push(
      `${String(flaky.size)} test${flaky.size === 1 ? "" : "s"} changed result between Jest runs and ${flaky.size === 1 ? "was" : "were"} left out of the comparison: ${[...flaky].slice(0, 5).map(displayKey).join("; ")}${flaky.size > 5 ? `; and ${String(flaky.size - 5)} more` : ""}`,
    );
  }
  if (usable.length < 3) notes.push(...problems);
  if (notes.length === 0 && nonZeroExit !== null) {
    notes.push(`Jest exited ${String(nonZeroExit)} although every test passed`);
  }
  const baseline: Baseline = {
    tests: first.tests,
    tsDiagnostics,
    runtimesMs,
    ...(flaky.size === 0 ? {} : { flaky: [...flaky] }),
    ...typecheck,
    ...(notes.length === 0 ? {} : { notes }),
  };
  baselineAssertionRuns.set(
    baseline,
    usable.map((rows) => withoutKeys(rows.passingAsserts, flaky)),
  );
  return baseline;
}

/** Test files Jest reported as failed without any test result (a suite that did not load). */
function filesThatDidNotRun(repoRoot: string, json: unknown): string[] {
  const files: string[] = [];
  for (const row of asArray(
    asRecord(json, "runner JSON").testResults,
    "testResults",
  )) {
    const result = asRecord(row, "test result file");
    const name = result.name ?? result.testFilePath;
    const assertions = result.assertionResults;
    if (
      result.status === "failed" &&
      typeof name === "string" &&
      (!Array.isArray(assertions) || assertions.length === 0)
    ) {
      files.push(repoRelativePath(repoRoot, name));
    }
  }
  return files;
}

/**
 * Keys whose result differs between the usable Jest runs. Nothing is set aside
 * when the runs agree as multisets (the comparison the gates use), so a stable
 * suite keeps every test in the comparison.
 */
async function flakyKeys(
  repoRoot: string,
  usable: readonly ExtractedTestRows[],
): Promise<Set<TestKey>> {
  const flaky = new Set<TestKey>();
  const first = usable[0];
  if (first === undefined) return flaky;
  for (const other of usable.slice(1)) {
    if (
      (await compareTestMultisets(repoRoot, first.tests, other.tests))
        .length === 0
    ) {
      continue;
    }
    for (const key of new Set([...first.tests.keys(), ...other.tests.keys()])) {
      if (first.tests.get(key) !== other.tests.get(key)) flaky.add(key);
    }
  }
  return flaky;
}

function withoutKeys(
  counts: ReadonlyMap<TestKey, number>,
  keys: ReadonlySet<TestKey>,
): ReadonlyMap<TestKey, number> {
  if (keys.size === 0) return counts;
  return new Map([...counts].filter(([key]) => !keys.has(key)));
}

function displayKey(key: TestKey): string {
  const parsed = parseKey(key);
  if (parsed === null) return key;
  return `${parsed.file} > ${[...parsed.ancestors, parsed.title].join(" > ")}`;
}
