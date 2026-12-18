import { readFile } from "node:fs/promises";
import type { Exec, Plan, RunEnv, TestKey } from "../contracts/index.js";
import { prepareCountRunner } from "./count-runner.js";
import {
  asRecord,
  runJsonRunner,
  runnerFailureStructure,
  type RawRun,
} from "./shared.js";
import {
  type AssertionNotes,
  behavioralJestArgs,
  envWithPlan,
  type ExtractedTestRows,
  notesByRun,
  optionalRecord,
  type SnapshotSummary,
  vitestMeasurements,
  type VitestProjectMeasurement,
  type VitestRun,
} from "./common.js";
import { mapJestArgsToVitest } from "./jest-run.js";
import { extractTests } from "./parity.js";

export function assertionNotes(run: VitestRun): AssertionNotes | undefined {
  return notesByRun.get(run);
}

function numberField(
  row: Record<string, unknown>,
  names: readonly string[],
): number | undefined {
  for (const name of names) {
    const value = row[name];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function snapshotSummary(json: unknown): SnapshotSummary | null {
  const root = asRecord(json, "Vitest JSON");
  const nested =
    typeof root.snapshot === "object" && root.snapshot !== null
      ? asRecord(root.snapshot, "Vitest snapshot summary")
      : root;
  const added = numberField(nested, [
    "numAddedSnapshots",
    "added",
    "addedSnapshots",
  ]);
  const updated = numberField(nested, [
    "numUpdatedSnapshots",
    "updated",
    "updatedSnapshots",
  ]);
  const unmatched = numberField(nested, [
    "numUnmatchedSnapshots",
    "unmatched",
    "unmatchedSnapshots",
  ]);
  if (added === undefined || updated === undefined || unmatched === undefined)
    return null;
  const matched = numberField(nested, [
    "numMatchedSnapshots",
    "matched",
    "matchedSnapshots",
  ]);
  return {
    added,
    updated,
    unmatched,
    ...(matched === undefined ? {} : { matched }),
  };
}

async function readVitestProjects(
  file: string,
): Promise<readonly VitestProjectMeasurement[]> {
  try {
    const decoded: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(decoded)) return [];
    return decoded.flatMap((row) => {
      const record = optionalRecord(row);
      if (
        record === undefined ||
        typeof record.name !== "string" ||
        typeof record.root !== "string" ||
        record.root.length === 0
      ) {
        return [];
      }
      return [{ name: record.name, root: record.root }];
    });
  } catch {
    return [];
  }
}

async function runVitestOnce(
  repoRoot: string,
  plan: Plan,
  exec: Exec,
  env: RunEnv,
  bin?: string,
): Promise<RawRun> {
  const mapped = mapJestArgsToVitest(
    behavioralJestArgs(plan.testCommand.jestArgs),
  );
  return runJsonRunner({
    repoRoot,
    exec,
    env: envWithPlan(plan, env),
    runner: "vitest",
    ...(bin === undefined ? {} : { bin }),
    args: [
      "run",
      ...mapped,
      "--reporter=json",
      "--includeTaskLocation",
      "--update=none",
      "--coverage.enabled=false",
    ],
  });
}

export async function runVitest(
  repoRoot: string,
  plan: Plan,
  exec: Exec,
  env: RunEnv,
): Promise<VitestRun> {
  const counter = await prepareCountRunner(repoRoot);
  try {
    const run = await runVitestOnce(repoRoot, plan, exec, env, counter.driver);
    const projects = await readVitestProjects(counter.projectsFile);
    let rows: ExtractedTestRows | null = null;
    let snapshots: SnapshotSummary | null = null;
    let measurementError: string | null = null;
    if (run.json === undefined) {
      measurementError = `measurement-invalid: Vitest JSON report was not produced (${runnerFailureStructure(run)})`;
    } else {
      try {
        rows = extractTests(repoRoot, run.json, counter.metaKey);
        snapshots = snapshotSummary(run.json);
        if (snapshots === null) {
          measurementError =
            "measurement-invalid: Vitest JSON has no snapshot added/updated/unmatched counters";
        }
      } catch (error) {
        measurementError = `measurement-invalid: ${error instanceof Error ? error.message : String(error)}`;
      }
    }

    const result: VitestRun = {
      exitCode: run.code,
      tests: rows?.tests ?? new Map(),
      failingFiles: rows === null ? [] : [...rows.failingFiles],
      outputByFile: rows?.outputByFile ?? new Map(),
    };
    vitestMeasurements.set(result, {
      ...(snapshots === null ? {} : { snapshotSummary: snapshots }),
      ...(measurementError === null ? {} : { measurementError }),
      ...(rows === null ? {} : { passingAsserts: rows.passingAsserts }),
      ...(projects.length === 0 ? {} : { projects }),
    });
    return result;
  } finally {
    await counter.cleanup();
  }
}

export function vitestAssertionCounts(
  run: VitestRun,
): ReadonlyMap<TestKey, number> | undefined {
  return vitestMeasurements.get(run)?.passingAsserts;
}

function median(rows: readonly number[]): number {
  const sorted = [...rows].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    const value = sorted[mid];
    if (value === undefined)
      throw new Error("cannot median an empty runtime list");
    return value;
  }
  const left = sorted[mid - 1];
  const right = sorted[mid];
  if (left === undefined || right === undefined) {
    throw new Error("cannot median an empty runtime list");
  }
  return (left + right) / 2;
}

export async function medianVitestRuntime(
  repoRoot: string,
  plan: Plan,
  exec: Exec,
  env: RunEnv,
): Promise<number> {
  const vitestTimes: number[] = [];
  for (let index = 0; index < 3; index += 1) {
    const vitestRun = await runVitestOnce(repoRoot, plan, exec, env);
    if (vitestRun.timedOut || vitestRun.code === null) {
      throw new Error(
        `invalid Vitest runtime measurement ${String(index + 1)}`,
      );
    }
    vitestTimes.push(vitestRun.runtimeMs);
  }
  return median(vitestTimes);
}
