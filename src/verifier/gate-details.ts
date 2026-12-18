import { readFile } from "node:fs/promises";
import path from "node:path";
import type {
  Baseline,
  Exec,
  Plan,
  RunEnv,
  TestKey,
  TypeDiagnostic,
} from "../contracts/index.js";
import {
  aggregateSignatures,
  eachTitleScan,
  staticTestSignatures,
  type StaticTestSignature,
} from "./assertions.js";
import {
  detachedAssertionRisks,
  floatingAssertionCalls,
} from "./async-assertions.js";
import { compareAssertionCounts } from "./assertion-counts.js";
import {
  canonicalizeTitle,
  captureTsConfigLoosening,
  captureTypeDiagnostics,
  normalizeRepoPath,
} from "./shared.js";
import {
  alignTitles,
  baselineAssertionRuns,
  gitShow,
  notesByRun,
  parseKey,
  testKey,
  vitestMeasurements,
  type VitestProjectMeasurement,
  type VitestRun,
} from "./common.js";
import { vitestAssertionCounts } from "./vitest-run.js";

function fileFromKey(key: TestKey): string {
  const parsed = parseKey(key);
  if (parsed === null)
    throw new Error(`measurement-invalid: non-canonical test key ${key}`);
  return parsed.file;
}

function staticKey(row: StaticTestSignature): TestKey {
  return testKey({
    file: row.file,
    ancestors: row.ancestors,
    title: row.title,
    ordinal: row.ordinal,
  });
}

function diagnosticKey(row: TypeDiagnostic): string {
  // Line and column are display metadata only: valid migration edits can shift
  // them without creating a new diagnostic.
  return JSON.stringify([row.file, row.code, row.message]);
}

function multiset(rows: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows) out.set(row, (out.get(row) ?? 0) + 1);
  return out;
}

export async function assertionSignatureDetail(input: {
  repoRoot: string;
  baseline: Baseline;
  plan: Plan;
  changedFiles: readonly string[];
  exec: Exec;
  env: RunEnv;
}): Promise<{ pass: boolean; detail: string }> {
  const problems: string[] = [];
  const fileSet = new Set<string>();
  for (const key of input.baseline.tests.keys()) {
    try {
      fileSet.add(fileFromKey(key));
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  const files = [...fileSet].sort();
  let comparedTests = 0;
  let aggregateFallbackFiles = 0;
  for (const file of files) {
    const beforeSource = await gitShow(
      input.repoRoot,
      file,
      input.exec,
      input.env,
    );
    if (beforeSource === null) {
      problems.push(`${file}: no committed baseline source available`);
      continue;
    }
    let afterSource: string;
    try {
      afterSource = await readFile(`${input.repoRoot}/${file}`, "utf8");
    } catch {
      problems.push(`${file}: current test file is missing`);
      continue;
    }
    const renamed = new Map(
      (
        alignTitles(
          eachTitleScan(file, beforeSource),
          eachTitleScan(file, afterSource),
        ) ?? []
      )
        .filter((pair) => pair.before !== pair.after)
        .map((pair) => [pair.before, pair.after] as const),
    );
    const renamedRows = staticTestSignatures(file, beforeSource).map((row) => ({
      ...row,
      title: renamed.get(row.title) ?? row.title,
      ancestors: row.ancestors.map((title) => renamed.get(title) ?? title),
    }));
    const ordinals = new Map<string, number>();
    const beforeRows = renamedRows.map((row) => {
      const base = JSON.stringify([
        normalizeRepoPath(row.file),
        row.ancestors.map(canonicalizeTitle),
        canonicalizeTitle(row.title),
      ]);
      const ordinal = ordinals.get(base) ?? 0;
      ordinals.set(base, ordinal + 1);
      return { ...row, ordinal };
    });
    const afterRows = staticTestSignatures(file, afterSource);
    const beforeMap = new Map(beforeRows.map((row) => [staticKey(row), row]));
    const afterMap = new Map(afterRows.map((row) => [staticKey(row), row]));
    const unmatchedBefore: StaticTestSignature[] = [];
    const unmatchedAfter: StaticTestSignature[] = [];
    let perTestCompared = 0;
    for (const [key, before] of beforeMap) {
      const after = afterMap.get(key);
      if (!after) {
        unmatchedBefore.push(before);
        continue;
      }
      perTestCompared += 1;
      if (after.expects < before.expects) {
        problems.push(
          `${file}: expect count decreased for ${key} (${String(before.expects)} -> ${String(after.expects)})`,
        );
      }
      if (after.matchers < before.matchers) {
        problems.push(
          `${file}: matcher count decreased for ${key} (${String(before.matchers)} -> ${String(after.matchers)})`,
        );
      }
      if (after.skip !== before.skip || after.only !== before.only) {
        problems.push(`${file}: skip/only flags changed for ${key}`);
      }
    }
    for (const [key, after] of afterMap) {
      if (!beforeMap.has(key)) unmatchedAfter.push(after);
    }
    comparedTests += perTestCompared;
    if (unmatchedBefore.length > 0 || unmatchedAfter.length > 0) {
      // Static keys can change when a repair rewrites a dynamic `.each` title.
      // Do not guess a positional alignment; compare only the residual aggregate.
      // Runtime parity still independently forbids added or missing tests.
      aggregateFallbackFiles += 1;
      const before = aggregateSignatures(unmatchedBefore);
      const after = aggregateSignatures(unmatchedAfter);
      if (after.expects < before.expects) {
        problems.push(`${file}: residual aggregate expect count decreased`);
      }
      if (after.matchers < before.matchers) {
        problems.push(`${file}: residual aggregate matcher count decreased`);
      }
      if (after.skips !== before.skips || after.onlys !== before.onlys) {
        problems.push(`${file}: residual aggregate skip/only counts changed`);
      }
    }
  }
  const inspectable = new Set<string>();
  const normalizeInspectable = (value: string): string | null => {
    try {
      return normalizeRepoPath(value);
    } catch {
      return null;
    }
  };
  for (const file of [
    ...files,
    ...input.plan.editable.tests,
    ...input.plan.editable.setup,
  ]) {
    const normalized = normalizeInspectable(file);
    if (normalized !== null) inspectable.add(normalized);
  }
  const changed = new Set<string>();
  for (const file of input.changedFiles) {
    const normalized = normalizeInspectable(file);
    if (normalized !== null && inspectable.has(normalized)) {
      changed.add(normalized);
    }
  }
  for (const file of [...changed].sort()) {
    const beforeSource =
      (await gitShow(input.repoRoot, file, input.exec, input.env)) ?? "";
    let afterSource: string;
    try {
      afterSource = await readFile(`${input.repoRoot}/${file}`, "utf8");
    } catch {
      continue;
    }
    for (const risk of detachedAssertionRisks(
      file,
      beforeSource,
      afterSource,
    )) {
      problems.push(
        `${file}:${String(risk.line)}: assertions may run after the test ends`,
      );
    }
  }

  return {
    pass: problems.length === 0,
    detail:
      problems.length === 0
        ? `compared ${String(comparedTests)} statically named tests; aggregate fallback used on ${String(aggregateFallbackFiles)} files`
        : problems.slice(0, 12).join("; "),
  };
}

export function scopeDetail(input: {
  plan: Plan;
  changedFiles: readonly string[];
}): {
  pass: boolean;
  detail: string;
} {
  const problems: string[] = [];
  const normalize = (value: string, label: string): string | null => {
    try {
      return normalizeRepoPath(value);
    } catch (error) {
      problems.push(
        `measurement-invalid: invalid ${label} ${value}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  };
  const editable = input.plan.editable;
  const allowed = new Set<string>();
  for (const group of [
    editable.tests,
    editable.setup,
    editable.snapshots,
    editable.config,
    editable.meta,
  ]) {
    for (const value of group) {
      const file = normalize(value, "plan path");
      if (file !== null) allowed.add(file);
    }
  }

  const changed = input.changedFiles
    .map((file) => normalize(file, "changed file"))
    .filter((file): file is string => file !== null);
  for (const file of changed) {
    if (!allowed.has(file))
      problems.push(`forbidden-file-change: ${file} is outside the plan`);
  }

  return {
    pass: problems.length === 0,
    detail:
      problems.length === 0
        ? `${String(changed.length)} changed files inside plan`
        : problems.slice(0, 12).join("; "),
  };
}

// Vitest's declaration files import package subpaths and newer lib types. A
// tsconfig on the older node10 module resolution, with skipLibCheck unset,
// reports errors inside them. The gate keeps failing (the migration never
// loosens type checking), and says what the one-line fix is.
// Paths are relative to the package, so a hoisted install starts with "../".
const VITEST_TYPE_FILE =
  /^(?:\.\.\/)*node_modules\/(?:vitest|vite|@vitest\/[^/]+)\//;
const DEPENDENCY_FILE = /^(?:\.\.\/)*node_modules\//;

const VITEST_TYPES_HINT =
  'Vitest\'s type files fail under the older node10 module resolution ("module": "commonjs" with no "moduleResolution"). Add "skipLibCheck": true to that tsconfig, then run verify; Parallel Blitz never loosens type checking itself';

/** The hint, when every new diagnostic is in a dependency's type files and
 * at least one is in Vitest's or Vite's; otherwise null. */
export function vitestTypesHint(
  newDiagnostics: readonly TypeDiagnostic[],
): string | null {
  const applies =
    newDiagnostics.some((row) => VITEST_TYPE_FILE.test(row.file ?? "")) &&
    newDiagnostics.every((row) => DEPENDENCY_FILE.test(row.file ?? ""));
  return applies ? VITEST_TYPES_HINT : null;
}

export async function typecheckDetail(input: {
  repoRoot: string;
  baseline: Baseline;
  plan: Plan;
  exec: Exec;
  env: RunEnv;
}): Promise<{ pass: boolean; detail: string }> {
  let current: readonly TypeDiagnostic[];
  let jestTypesConfigs: readonly string[];
  let configCount: number;
  let loosening: readonly string[];
  try {
    const capture = await captureTypeDiagnostics(
      input.repoRoot,
      input.exec,
      input.env,
    );
    current = capture.diagnostics;
    jestTypesConfigs = capture.jestTypesConfigs;
    configCount = capture.configCount;
    loosening = await captureTsConfigLoosening(
      input.repoRoot,
      input.exec,
      input.env,
    );
  } catch (error) {
    return {
      pass: false,
      detail: `measurement-invalid: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const before = multiset(input.baseline.tsDiagnostics.map(diagnosticKey));
  const newRows: string[] = [...loosening];
  if (input.plan.jestCoexist === undefined) {
    for (const config of jestTypesConfigs) {
      newRows.push(
        `${config}: compilerOptions.types still includes Jest types`,
      );
    }
  }
  const newDiagnostics: TypeDiagnostic[] = [];
  for (const row of current) {
    const key = diagnosticKey(row);
    const count = before.get(key) ?? 0;
    if (count === 0) {
      newDiagnostics.push(row);
    } else {
      before.set(key, count - 1);
    }
  }
  const hint = vitestTypesHint(newDiagnostics);
  if (hint !== null) newRows.push(hint);
  for (const row of newDiagnostics) {
    newRows.push(
      `${row.file ?? "<project>"}: TS${String(row.code)} ${row.message}`,
    );
  }
  return {
    pass: newRows.length === 0,
    detail:
      newRows.length === 0
        ? configCount === 0 && input.baseline.tsDiagnostics.length === 0
          ? "no tsconfig in this project; nothing to typecheck"
          : `${String(current.length)} current diagnostics; none new`
        : newRows.slice(0, 10).join("; "),
  };
}

function vitestProjectByTestKey(
  repoRoot: string,
  keys: Iterable<TestKey>,
  projects: readonly VitestProjectMeasurement[],
): ReadonlyMap<string, string> | undefined {
  const roots = projects.flatMap((project) => {
    if (project.root.length === 0) return [];
    return [
      {
        name: project.name.length > 0 ? project.name : "<unnamed>",
        root: path.resolve(project.root),
      },
    ];
  });
  if (roots.length === 0) return undefined;
  const out = new Map<string, string>();
  for (const key of keys) {
    const parsed = parseKey(key);
    if (parsed === null) continue;
    const absolute = path.resolve(repoRoot, parsed.file);
    let best: { name: string; root: string } | undefined;
    for (const project of roots) {
      const prefix = project.root.endsWith(path.sep)
        ? project.root
        : project.root + path.sep;
      if (absolute !== project.root && !absolute.startsWith(prefix)) continue;
      if (best === undefined || project.root.length > best.root.length) {
        best = project;
      }
    }
    if (best !== undefined) out.set(key, best.name);
  }
  return out.size === 0 ? undefined : out;
}

async function floatingAssertionLinesFromGit(
  repoRoot: string,
  file: string,
  before: string,
  exec: Exec,
  env: RunEnv,
): Promise<readonly number[]> {
  const requested = new Set<string>();
  floatingAssertionCalls(file, before, (spec) => {
    requested.add(spec);
    return null;
  });
  const sources = new Map<string, string>();
  for (const spec of requested) {
    let repoFile: string;
    try {
      repoFile = normalizeRepoPath(
        path.posix.join(path.posix.dirname(file), spec),
      );
    } catch {
      continue;
    }
    const source = await gitShow(repoRoot, repoFile, exec, env);
    if (source !== null) sources.set(spec, source);
  }
  return floatingAssertionCalls(
    file,
    before,
    (spec) => sources.get(spec) ?? null,
  );
}

export async function assertionCountDetail(input: {
  repoRoot: string;
  baseline: Baseline;
  vitest: VitestRun;
  pairedKeys: ReadonlyMap<TestKey, TestKey>;
  exec: Exec;
  env: RunEnv;
}): Promise<{ problems: string[]; detail: string }> {
  const jest = baselineAssertionRuns.get(input.baseline);
  const counted = vitestAssertionCounts(input.vitest);
  if (jest === undefined || counted === undefined) {
    return { problems: ["executed assertions were not counted"], detail: "" };
  }
  // Older Jest versions report no per-test assertion counts; then the counts
  // are not compared (the static assertion signature still is).
  if (
    jest.every((run) => run.size === 0) &&
    [...input.baseline.tests.values()].includes("passed")
  ) {
    return {
      problems: [],
      detail:
        "executed assertion counts not compared: this Jest version does not report them",
    };
  }
  const vitest = new Map<string, number>();
  const flaky = new Set<string>(input.baseline.flaky ?? []);
  for (const [key, count] of counted) {
    const baselineKey = input.pairedKeys.get(key) ?? key;
    if (!flaky.has(baselineKey)) vitest.set(baselineKey, count);
  }
  const passedInBoth = new Set<string>();
  for (const [vitestKey, vitestStatus] of input.vitest.tests) {
    if (vitestStatus !== "passed") continue;
    const baselineKey = input.pairedKeys.get(vitestKey) ?? vitestKey;
    if (flaky.has(baselineKey)) continue;
    if (input.baseline.tests.get(baselineKey) === "passed") {
      passedInBoth.add(baselineKey);
    }
  }
  const files = new Set<string>();
  for (const key of input.baseline.tests.keys()) files.add(fileFromKey(key));
  const concurrentFiles = new Set<string>();
  const floatingFiles = new Map<
    string,
    { readonly calls: number; readonly firstLine: number }
  >();
  let expects = false;
  for (const file of files) {
    const before =
      (await gitShow(input.repoRoot, file, input.exec, input.env)) ?? "";
    let after = "";
    try {
      after = await readFile(`${input.repoRoot}/${file}`, "utf8");
    } catch {
      // A missing file is gate 2's finding.
    }
    if (/\.concurrent\b/.test(before) || /\.concurrent\b/.test(after)) {
      concurrentFiles.add(file);
    }
    const floatingLines = await floatingAssertionLinesFromGit(
      input.repoRoot,
      file,
      before,
      input.exec,
      input.env,
    );
    const floatingLine = floatingLines[0];
    if (floatingLine !== undefined) {
      floatingFiles.set(file, {
        calls: floatingLines.length,
        firstLine: floatingLine,
      });
    }
    if (/\bexpect\s*\(/.test(before)) expects = true;
  }
  const total = jest
    .flatMap((run) => [...run.values()])
    .reduce((sum, count) => sum + count, 0);
  const projects = vitestMeasurements.get(input.vitest)?.projects ?? [];
  const vitestProjectByKey = vitestProjectByTestKey(
    input.repoRoot,
    input.baseline.tests.keys(),
    projects,
  );
  const compared = compareAssertionCounts({
    jest,
    vitest,
    concurrentFiles,
    floatingFiles,
    passedInBoth,
    ...(vitestProjectByKey === undefined ? {} : { vitestProjectByKey }),
  });
  notesByRun.set(input.vitest, {
    zero: compared.zero,
    varying: compared.varying,
    gained: compared.gained,
  });
  const problems = [...compared.problems];
  if (total === 0 && expects && (jest[0]?.size ?? 0) > 0) {
    problems.unshift(
      "measurement-invalid: the Jest report counts no executed assertions (jest-jasmine2 does not)",
    );
  }
  const parts = [
    `executed assertions equal in ${String(vitest.size - compared.varying.length - compared.gained.length)} tests`,
  ];
  if (compared.zero.length > 0) {
    parts.push(
      `${String(compared.zero.length)} tests ran no assertions in both`,
    );
  }
  if (compared.varying.length > 0) {
    parts.push(
      `${String(compared.varying.length)} tests vary in Jest and were not compared`,
    );
  }
  if (compared.gained.length > 0) {
    parts.push(
      `${String(compared.gained.length)} tests ran assertions only in Vitest (none in Jest, passed in both)`,
    );
  }
  parts.push(...compared.notes);
  return { problems, detail: parts.join("; ") };
}
