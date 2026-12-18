import { readFile } from "node:fs/promises";
import type { TestKey, TestStatus } from "../contracts/index.js";
import {
  asArray,
  asRecord,
  canonicalizeTestFrameworkWords,
  canonicalizeTitle,
  mapStatus,
  repoRelativePath,
} from "./shared.js";
import {
  type ExtractedTestRows,
  optionalRecord,
  pairRuntimeIntegerEachRows,
  parityProblem,
  type ParityProblem,
  parseKey,
  testKey,
} from "./common.js";

interface ExtractedTitleRow {
  readonly key: TestKey;
  readonly ancestors: readonly string[];
  readonly title: string;
}

const titleRowsByTests = new WeakMap<
  ReadonlyMap<TestKey, TestStatus>,
  readonly ExtractedTitleRow[]
>();

export function extractTests(
  repoRoot: string,
  json: unknown,
  metaKey?: string,
): ExtractedTestRows {
  const root = asRecord(json, "runner JSON");
  const files = asArray(root.testResults, "runner JSON testResults");
  if (
    typeof root.numTotalTests !== "number" ||
    !Number.isFinite(root.numTotalTests)
  ) {
    throw new Error("runner JSON is missing numTotalTests");
  }
  const tests = new Map<TestKey, TestStatus>();
  const passingAsserts = new Map<TestKey, number>();
  const ordinals = new Map<string, number>();
  const titleRows: ExtractedTitleRow[] = [];
  const duplicateBaseKeys = new Set<string>();
  const output = new Map<string, string[]>();
  const failing = new Set<string>();
  let detailedCount = 0;
  for (const fileRow of files) {
    const fileObject = asRecord(fileRow, "test result file");
    const rawName = fileObject.name ?? fileObject.testFilePath;
    if (typeof rawName !== "string") {
      throw new Error("runner JSON test result is missing its file path");
    }
    const file = repoRelativePath(repoRoot, rawName);
    const assertions = asArray(
      fileObject.assertionResults,
      `assertionResults for ${file}`,
    );
    if (
      typeof fileObject.message === "string" &&
      fileObject.message.length > 0
    ) {
      output.set(file, [fileObject.message]);
    }
    let fileFailed = fileObject.status === "failed";
    for (const assertionRow of assertions) {
      const assertion = asRecord(assertionRow, "assertion result");
      if (typeof assertion.title !== "string") {
        throw new Error(`assertion in ${file} is missing title`);
      }
      const ancestors = asArray(
        assertion.ancestorTitles ?? [],
        `ancestorTitles for ${assertion.title}`,
      ).map((part) => {
        if (typeof part !== "string") {
          throw new Error(`non-string ancestor title in ${file}`);
        }
        return part;
      });
      const base = JSON.stringify([
        file,
        ancestors.map(canonicalizeTitle),
        canonicalizeTitle(assertion.title),
      ]);
      if (ordinals.has(base)) duplicateBaseKeys.add(base);
      const ordinal = ordinals.get(base) ?? 0;
      ordinals.set(base, ordinal + 1);
      const key = testKey({
        file,
        ancestors,
        title: assertion.title,
        ordinal,
      });
      titleRows.push({
        key,
        ancestors,
        title: assertion.title,
      });
      const status = mapStatus(assertion.status);
      tests.set(key, status);
      const passingAssertCount =
        metaKey === undefined
          ? assertion.numPassingAsserts
          : optionalRecord(assertion.meta)?.[metaKey];
      if (
        status === "passed" &&
        Number.isInteger(passingAssertCount) &&
        (passingAssertCount as number) >= 0
      ) {
        passingAsserts.set(key, passingAssertCount as number);
      }
      detailedCount += 1;
      if (status === "failed") fileFailed = true;
      const messages = asArray(
        assertion.failureMessages ?? [],
        "failureMessages",
      ).filter((x): x is string => typeof x === "string");
      if (messages.length > 0) {
        output.set(file, [...(output.get(file) ?? []), ...messages]);
      }
    }
    if (fileFailed) failing.add(file);
  }
  if (detailedCount !== root.numTotalTests) {
    throw new Error(
      `runner JSON detailed ${String(detailedCount)} tests but numTotalTests is ${String(root.numTotalTests)}`,
    );
  }
  if (tests.size !== detailedCount) {
    throw new Error(
      `runner JSON detailed ${String(detailedCount)} tests but only ${String(tests.size)} distinct canonical keys`,
    );
  }
  const outputByFile = new Map<string, string>();
  for (const [file, parts] of output)
    outputByFile.set(file, parts.join("\n\n"));
  titleRowsByTests.set(tests, titleRows);
  return {
    tests,
    passingAsserts,
    duplicateBaseKeys,
    outputByFile,
    failingFiles: [...failing].sort(),
  };
}

function groupedStatuses(tests: ReadonlyMap<TestKey, TestStatus>): {
  readonly groups: ReadonlyMap<string, TestStatus[]>;
  readonly errors: string[];
} {
  const groups = new Map<string, TestStatus[]>();
  const errors: string[] = [];
  for (const [key, status] of tests) {
    const parsed = parseKey(key);
    if (parsed === null) {
      errors.push(`measurement-invalid: non-canonical test key ${key}`);
      continue;
    }
    groups.set(parsed.baseKey, [...(groups.get(parsed.baseKey) ?? []), status]);
  }
  return { groups, errors };
}

/**
 * Compare identity/status as a multiset after erasing the storage ordinal.
 * Exact duplicate names pass only when every occurrence has one identical
 * status; mixed-status duplicates are ambiguous because runner order is not a
 * portable identity and must not be used for attribution.
 */
export function compareTestParityRows(
  baseline: ReadonlyMap<TestKey, TestStatus>,
  vitest: ReadonlyMap<TestKey, TestStatus>,
): ParityProblem[] {
  const left = groupedStatuses(baseline);
  const right = groupedStatuses(vitest);
  const problems = [...left.errors, ...right.errors].map((text) =>
    parityProblem("measurement-invalid", null, text),
  );
  const keys = [
    ...new Set([...left.groups.keys(), ...right.groups.keys()]),
  ].sort();
  for (const key of keys) {
    const before = left.groups.get(key) ?? [];
    const after = right.groups.get(key) ?? [];
    if (before.length === 0) {
      problems.push(parityProblem("added", key, `added-in-vitest: ${key}`));
    } else if (after.length === 0) {
      problems.push(parityProblem("missing", key, `missing-in-vitest: ${key}`));
    } else if (before.length !== after.length) {
      problems.push(
        parityProblem(
          "count",
          key,
          `duplicate-count-mismatch: ${key} baseline ${String(before.length)} vitest ${String(after.length)}`,
        ),
      );
    } else if (before.length === 1) {
      if (before[0] !== after[0]) {
        problems.push(
          parityProblem(
            "status",
            key,
            `status-mismatch: ${key} ${String(before[0])} -> ${String(after[0])}`,
          ),
        );
      }
    } else if (new Set([...before, ...after]).size !== 1) {
      problems.push(
        parityProblem("ambiguous", key, `duplicate-ambiguous-status: ${key}`),
      );
    }
  }
  return problems;
}

function differsOnlyByTestFrameworkWord(
  before: string,
  after: string,
): boolean {
  return (
    before !== after &&
    canonicalizeTestFrameworkWords(before) ===
      canonicalizeTestFrameworkWords(after)
  );
}

export function jestVitestTitleNotices(
  baseline: ReadonlyMap<TestKey, TestStatus>,
  vitest: ReadonlyMap<TestKey, TestStatus>,
): string[] {
  const vitestRows = new Map(
    (titleRowsByTests.get(vitest) ?? []).map((row) => [row.key, row] as const),
  );
  const notices: string[] = [];
  for (const baselineRow of titleRowsByTests.get(baseline) ?? []) {
    const vitestRow = vitestRows.get(baselineRow.key);
    if (vitestRow === undefined) continue;
    const beforePath = [...baselineRow.ancestors, baselineRow.title];
    const afterPath = [...vitestRow.ancestors, vitestRow.title];
    let mapped = false;
    let onlyMapping = beforePath.length === afterPath.length;
    for (let index = 0; index < beforePath.length; index += 1) {
      const before = beforePath[index] ?? "";
      const after = afterPath[index] ?? "";
      if (before === after) continue;
      if (differsOnlyByTestFrameworkWord(before, after)) {
        mapped = true;
      } else {
        onlyMapping = false;
      }
    }
    if (mapped && onlyMapping) {
      notices.push(
        `title calibration: ${beforePath.join(" > ")} ~ ${afterPath.join(" > ")}`,
      );
    }
  }
  return notices;
}

export async function compareTestMultisets(
  repoRoot: string,
  baseline: ReadonlyMap<TestKey, TestStatus>,
  vitest: ReadonlyMap<TestKey, TestStatus>,
): Promise<string[]> {
  const problems = compareTestParityRows(baseline, vitest);
  const candidateFiles = new Set<string>();
  for (const problem of problems) {
    if (
      (problem.kind === "missing" || problem.kind === "added") &&
      problem.file !== null
    ) {
      candidateFiles.add(problem.file);
    }
  }
  const pairedKeys = new Map<TestKey, TestKey>();
  for (const file of [...candidateFiles].sort()) {
    let source: string;
    try {
      source = await readFile(`${repoRoot}/${file}`, "utf8");
    } catch {
      continue;
    }
    const pairing = pairRuntimeIntegerEachRows({
      file,
      source,
      left: baseline,
      right: vitest,
    });
    for (const [rightKey, leftKey] of pairing.pairs) {
      pairedKeys.set(rightKey, leftKey);
    }
  }
  return filterRuntimeIntegerPairedProblems(problems, pairedKeys).map(
    (row) => row.text,
  );
}

function filterRuntimeIntegerPairedProblems(
  problems: readonly ParityProblem[],
  pairs: ReadonlyMap<TestKey, TestKey>,
): ParityProblem[] {
  if (pairs.size === 0) return [...problems];
  const pairedBaseKeys = new Set<string>();
  for (const [rightKey, leftKey] of pairs) {
    const right = parseKey(rightKey);
    const left = parseKey(leftKey);
    if (right !== null) pairedBaseKeys.add(right.baseKey);
    if (left !== null) pairedBaseKeys.add(left.baseKey);
  }
  return problems.filter(
    (problem) =>
      problem.baseKey === null ||
      !pairedBaseKeys.has(problem.baseKey) ||
      (problem.kind !== "missing" && problem.kind !== "added"),
  );
}
