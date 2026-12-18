import type {
  Baseline,
  Exec,
  GateResult,
  Plan,
  RunEnv,
  TestKey,
} from "../contracts/index.js";
import { parityProblem, vitestMeasurements, type VitestRun } from "./common.js";
import { compareTestParityRows, jestVitestTitleNotices } from "./parity.js";
import { repairEachTitleParity } from "./each-titles.js";
import {
  assertionCountDetail,
  assertionSignatureDetail,
  scopeDetail,
  typecheckDetail,
} from "./gate-details.js";

export {
  testKey,
  parseKey,
  type AssertionNotes,
  type VitestRun,
  type RuntimeIntegerEachPairing,
  pairRuntimeIntegerEachRows,
} from "./common.js";
export {
  extractTests,
  compareTestParityRows,
  jestVitestTitleNotices,
} from "./parity.js";
export {
  jestConfigInvocations,
  baselineAssertionCounts,
  restoreBaselineAssertionCounts,
  captureBaseline,
} from "./jest-run.js";
export {
  assertionNotes,
  runVitest,
  vitestAssertionCounts,
  medianVitestRuntime,
} from "./vitest-run.js";
export { repairEachTitleParity } from "./each-titles.js";

export async function checkGates(input: {
  repoRoot: string;
  baseline: Baseline;
  vitest: VitestRun;
  plan: Plan;
  changedFiles: readonly string[];
  exec: Exec;
  env: RunEnv;
}): Promise<GateResult[]> {
  const vitestMeasurement = vitestMeasurements.get(input.vitest) ?? {};
  const flaky = new Set<TestKey>(input.baseline.flaky ?? []);
  const baselineTests = withoutKeys(input.baseline.tests, flaky);
  const vitestTests = withoutKeys(input.vitest.tests, flaky);
  const parityRows = compareTestParityRows(baselineTests, vitestTests);
  if (vitestMeasurement.measurementError !== undefined) {
    parityRows.push(
      parityProblem(
        "measurement-invalid",
        null,
        vitestMeasurement.measurementError,
      ),
    );
  }
  const repaired = await repairEachTitleParity({
    repoRoot: input.repoRoot,
    baseline: baselineTests,
    vitest: vitestTests,
    exec: input.exec,
    env: input.env,
    problems: parityRows,
  });
  const parityProblems = repaired.problems.map((problem) => problem.text);
  const titleNotices = [
    ...(repaired.runtimeIntegerRows > 0
      ? [
          `${String(repaired.runtimeIntegerRows)} each row${repaired.runtimeIntegerRows === 1 ? "" : "s"} paired by position (run-time integer)`,
        ]
      : []),
    ...repaired.notices,
    ...jestVitestTitleNotices(baselineTests, vitestTests),
    ...(flaky.size > 0
      ? [
          `${String(flaky.size)} test${flaky.size === 1 ? "" : "s"} left out because ${flaky.size === 1 ? "its" : "their"} Jest result changed between runs`,
        ]
      : []),
  ];
  const assertion = await assertionSignatureDetail(input);
  const counts = await assertionCountDetail({
    ...input,
    pairedKeys: repaired.pairedKeys,
  });
  const countProblems =
    counts.problems.length > 10
      ? [
          ...counts.problems.slice(0, 10),
          `and ${String(counts.problems.length - 10)} more`,
        ]
      : counts.problems;
  const scope = scopeDetail(input);
  const typecheck =
    input.baseline.typecheckUnavailable === undefined
      ? await typecheckDetail(input)
      : {
          pass: false,
          detail: `not checked: ${input.baseline.typecheckUnavailable}`,
        };
  const unavailable =
    input.baseline.unavailable === undefined
      ? undefined
      : `not checked: Jest produced no usable report (${input.baseline.unavailable})`;
  const failedUnderJest = [...baselineTests.values()].filter(
    (status) => status === "failed",
  ).length;
  const snapshots = vitestMeasurement.snapshotSummary;
  const snapshotProblems: string[] = [];
  if (!snapshots) {
    snapshotProblems.push("Vitest JSON did not expose snapshot counters");
  } else {
    if (snapshots.added !== 0) {
      snapshotProblems.push(`${String(snapshots.added)} snapshots added`);
    }
    if (snapshots.updated !== 0) {
      snapshotProblems.push(`${String(snapshots.updated)} snapshots updated`);
    }
    if (snapshots.unmatched !== 0) {
      snapshotProblems.push(
        `${String(snapshots.unmatched)} snapshots unmatched`,
      );
    }
  }
  return [
    {
      gate: "vitest-exit",
      pass:
        input.vitest.exitCode === 0 &&
        vitestMeasurement.measurementError === undefined,
      detail:
        vitestMeasurement.measurementError ??
        (input.vitest.exitCode === 0
          ? "Vitest exited 0 with a verifier-controlled JSON report"
          : `Vitest exited ${String(input.vitest.exitCode)}${failedUnderJest > 0 ? ` (${String(failedUnderJest)} test${failedUnderJest === 1 ? "" : "s"} already failed under Jest)` : ""}`),
    },
    {
      gate: "per-test-parity",
      pass: unavailable === undefined && parityProblems.length === 0,
      detail:
        unavailable ??
        (parityProblems.length === 0
          ? [
              `${String(input.baseline.tests.size)} baseline tests match by canonical key and status${repaired.repairedRows > 0 ? ` (${String(repaired.repairedRows)} by .each row order)` : ""}`,
              ...titleNotices,
            ].join("; ")
          : [...parityProblems.slice(0, 12), ...titleNotices].join("; ")),
    },
    {
      gate: "assertion-signature",
      pass:
        unavailable === undefined &&
        assertion.pass &&
        counts.problems.length === 0,
      detail:
        unavailable ??
        [
          assertion.detail,
          ...(counts.problems.length > 0 ? countProblems : [counts.detail]),
        ].join("; "),
    },
    { gate: "scope", pass: scope.pass, detail: scope.detail },
    {
      gate: "typecheck-ratchet",
      pass: typecheck.pass,
      detail: typecheck.detail,
    },
    {
      gate: "snapshots",
      pass: snapshotProblems.length === 0,
      detail:
        snapshotProblems.length === 0
          ? snapshotPassDetail(snapshots?.matched)
          : snapshotProblems.slice(0, 10).join("; "),
    },
  ];
}

function snapshotPassDetail(matched: number | undefined): string {
  if (matched === 0) return "the suite has no snapshots; updates disabled";
  const prefix = matched === undefined ? "" : `${String(matched)} matched; `;
  return `${prefix}no snapshots added, updated or unmatched; updates disabled`;
}

export { withGateBaselineRef } from "./shared.js";

export {
  Gate0SetupError,
  classifyResolutionPaths,
  extractModuleSpecifiers,
  extractSpecifiersFromSource,
  normalizeBuiltinSpecifier,
  runGate0ResolutionParity,
  scanModuleSpecifiers,
} from "./gate0-resolution.js";

export type {
  Gate0Divergence,
  Gate0DivergenceKind,
  Gate0ModuleSpecifier,
  Gate0PathClassificationInput,
  Gate0ResolutionOptions,
  Gate0ResolutionReport,
  Gate0SpecifierKind,
} from "./gate0-resolution.js";

function withoutKeys<T>(
  rows: ReadonlyMap<TestKey, T>,
  keys: ReadonlySet<TestKey>,
): ReadonlyMap<TestKey, T> {
  if (keys.size === 0) return rows;
  return new Map([...rows].filter(([key]) => !keys.has(key)));
}
