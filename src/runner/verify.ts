import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type {
  Baseline,
  Plan,
  RunReport,
  TestKey,
  TestStatus,
  TypeDiagnostic,
} from "../contracts/index.js";
import { Refusal } from "../contracts/index.js";
import { gitArgs, gitEnv, scrubEnv } from "../security/index.js";
import {
  baselineAssertionCounts,
  checkGates,
  restoreBaselineAssertionCounts,
  runVitest,
  withGateBaselineRef,
} from "../verifier/index.js";

import { makeExec } from "./exec.js";
import { insideRepo } from "./paths.js";
import { assertRuntimeNode } from "./preflight.js";

/** Marks a test file that still failed when the migration finished. */
export const TODO_MARKER = "TODO(parallel-blitz)";

/**
 * What `verify` needs from the migration run: the commit it started from, the
 * plan and the Jest baseline. Saved inside the repository's git directory, so
 * it is never committed and belongs to this clone only.
 */
interface RunState {
  readonly schema: "parallel-blitz/run-state@3";
  readonly baseCommit: string;
  readonly packageDir: string | null;
  readonly plan: Plan;
  readonly baseline: {
    readonly tests: readonly (readonly [string, TestStatus])[];
    readonly tsDiagnostics: readonly TypeDiagnostic[];
    readonly runtimesMs: readonly number[];
    /** Executed assertions per test, one list per Jest baseline run. */
    readonly assertionRuns: readonly (readonly (readonly [string, number])[])[];
    readonly flaky?: readonly string[];
    readonly unavailable?: string;
    readonly typecheckUnavailable?: string;
  };
}

async function git(gitRoot: string, args: readonly string[]): Promise<string> {
  const result = await makeExec().run({
    argv: ["git", ...gitArgs(args)],
    cwd: gitRoot,
    env: gitEnv(scrubEnv(process.env, "test")).env,
    timeoutMs: 30_000,
  });
  if (result.code !== 0 || result.timedOut)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

async function stateFile(gitRoot: string): Promise<string> {
  const gitDir = (await git(gitRoot, ["rev-parse", "--absolute-git-dir"]))
    .trim()
    .replace(/\r$/, "");
  return join(gitDir, "parallel-blitz", "run.json");
}

export async function headCommit(gitRoot: string): Promise<string> {
  return (await git(gitRoot, ["rev-parse", "HEAD"])).trim();
}

export async function saveRunState(
  gitRoot: string,
  state: {
    baseCommit: string;
    packageDir: string | null;
    plan: Plan;
    baseline: Baseline;
  },
): Promise<void> {
  const file = await stateFile(gitRoot);
  const saved: RunState = {
    schema: "parallel-blitz/run-state@3",
    baseCommit: state.baseCommit,
    packageDir: state.packageDir,
    plan: state.plan,
    baseline: {
      tests: [...state.baseline.tests.entries()],
      tsDiagnostics: state.baseline.tsDiagnostics,
      runtimesMs: state.baseline.runtimesMs,
      assertionRuns: (baselineAssertionCounts(state.baseline) ?? []).map(
        (run) => [...run.entries()],
      ),
      ...partialBaselineFields(state.baseline),
    },
  };
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, `${JSON.stringify(saved)}\n`, "utf8");
}

function partialBaselineFields(baseline: {
  readonly flaky?: readonly string[];
  readonly unavailable?: string;
  readonly typecheckUnavailable?: string;
}): Pick<Baseline, "flaky" | "unavailable" | "typecheckUnavailable"> {
  return {
    ...(baseline.flaky === undefined
      ? {}
      : { flaky: baseline.flaky as readonly TestKey[] }),
    ...(baseline.unavailable === undefined
      ? {}
      : { unavailable: baseline.unavailable }),
    ...(baseline.typecheckUnavailable === undefined
      ? {}
      : { typecheckUnavailable: baseline.typecheckUnavailable }),
  };
}

async function loadRunState(gitRoot: string): Promise<RunState> {
  let text: string;
  try {
    text = await readFile(await stateFile(gitRoot), "utf8");
  } catch {
    throw new Refusal(
      "out-of-scope",
      "no migration run found in this clone: run `parallel-blitz` first, then `parallel-blitz verify` after your fixes",
    );
  }
  const state = JSON.parse(text) as Partial<RunState>;
  if (state.schema !== "parallel-blitz/run-state@3")
    throw new Refusal(
      "out-of-scope",
      "the saved migration run is from another version; run `parallel-blitz` again",
    );
  return state as RunState;
}

/** Files changed since the run's base commit, committed or not. */
async function changedSince(
  gitRoot: string,
  baseCommit: string,
  packageDir: string | null,
): Promise<string[]> {
  const lines = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  const files = [
    ...lines(await git(gitRoot, ["diff", "--name-only", baseCommit])),
    ...lines(
      await git(gitRoot, ["ls-files", "--others", "--exclude-standard"]),
    ),
  ];
  const prefix = packageDir === null ? "" : `${packageDir}/`;
  return [...new Set(files)]
    .filter((file) => file.startsWith(prefix))
    .map((file) => file.slice(prefix.length))
    .sort();
}

/**
 * Re-runs Vitest and the six gates on the working tree after manual fixes,
 * against the Jest baseline saved by the migration run.
 */
export async function runVerify(opts: {
  readonly repoRoot: string;
}): Promise<RunReport> {
  assertRuntimeNode();
  const gitRoot = opts.repoRoot;
  const state = await loadRunState(gitRoot);
  const root =
    state.packageDir === null ? gitRoot : join(gitRoot, state.packageDir);
  const exec = makeExec();
  const env = scrubEnv(process.env, "test");
  const baseline: Baseline = {
    tests: new Map(
      state.baseline.tests.map(([key, status]) => [key as TestKey, status]),
    ),
    tsDiagnostics: state.baseline.tsDiagnostics,
    runtimesMs: state.baseline.runtimesMs,
    ...partialBaselineFields(state.baseline),
  };
  if (state.baseline.assertionRuns.length > 0)
    restoreBaselineAssertionCounts(
      baseline,
      state.baseline.assertionRuns.map(
        (run) => new Map(run.map(([key, count]) => [key as TestKey, count])),
      ),
    );
  const vitest = await runVitest(root, state.plan, exec, env);
  const changedFiles = await changedSince(
    gitRoot,
    state.baseCommit,
    state.packageDir,
  );
  const gates = await withGateBaselineRef(state.baseCommit, () =>
    checkGates({
      repoRoot: root,
      baseline,
      vitest,
      plan: state.plan,
      changedFiles,
      exec,
      env,
    }),
  );
  const stopped: { file: string; reason: string }[] = vitest.failingFiles.map(
    (file) => ({ file, reason: "fails under Vitest" }),
  );
  for (const file of state.plan.editable.tests) {
    if (stopped.some((row) => row.file === file)) continue;
    const text = await readFile(insideRepo(root, file), "utf8").catch(() => "");
    if (text.includes(TODO_MARKER))
      stopped.push({
        file,
        reason: `passes, but still has a ${TODO_MARKER} comment to remove`,
      });
  }
  const sorted = [...baseline.runtimesMs].sort((a, b) => a - b);
  return {
    schema: "parallel-blitz/run@1",
    outcome:
      stopped.length === 0 && gates.every((gate) => gate.pass)
        ? "green"
        : "draft",
    gates,
    stopped,
    notices: [],
    assertions: null,
    stages: { codemod: 0, pattern: 0, stopped: stopped.length },
    runtimes: {
      jestMs: sorted[Math.floor(sorted.length / 2)] ?? 0,
      vitestMs: 0,
    },
  };
}
