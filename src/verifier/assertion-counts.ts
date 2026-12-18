export interface FloatingAssertionFile {
  readonly calls: number;
  readonly firstLine: number;
}

export interface AssertionCountInput {
  readonly jest: readonly ReadonlyMap<string, number>[];
  readonly vitest: ReadonlyMap<string, number>;
  readonly concurrentFiles: ReadonlySet<string>;
  readonly floatingFiles?: ReadonlyMap<string, FloatingAssertionFile>;
  readonly passedInBoth?: ReadonlySet<string>;
  readonly vitestProjectByKey?: ReadonlyMap<string, string>;
}

export interface AssertionCountResult {
  readonly problems: readonly string[];
  readonly zero: readonly string[];
  readonly varying: readonly string[];
  readonly gained: readonly string[];
  readonly notes: readonly string[];
}

interface ParsedAssertionKey {
  readonly file: string;
  readonly ancestors: readonly string[];
  readonly title: string;
}

interface MutableResult {
  readonly problems: string[];
  readonly zero: string[];
  readonly varying: string[];
  readonly gained: string[];
  readonly notes: string[];
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return (
    isUnknownArray(value) && value.every((part) => typeof part === "string")
  );
}

function parseKey(key: string): ParsedAssertionKey {
  const decoded: unknown = JSON.parse(key);
  if (!isUnknownArray(decoded)) throw new Error("assertion key is not a list");
  const [file, ancestors, title] = decoded;
  if (
    typeof file !== "string" ||
    !isStringArray(ancestors) ||
    typeof title !== "string"
  ) {
    throw new Error("assertion key is malformed");
  }
  return { file, ancestors, title };
}

function labelFor(key: ParsedAssertionKey): string {
  return [key.file, ...key.ancestors, key.title].join(" > ");
}

function compareCounts(
  label: string,
  jestCounts: readonly number[],
  vitestCount: number,
  out: MutableResult,
  zeroLabels: readonly string[] = [label],
): void {
  const first = jestCounts[0] ?? 0;
  if (jestCounts.every((count) => count === first)) {
    if (vitestCount === first) {
      if (first === 0) out.zero.push(...zeroLabels);
    } else {
      out.problems.push(
        `${label}: ${String(first)} assertions ran in Jest, ${String(vitestCount)} in Vitest`,
      );
    }
    return;
  }

  // The count changes between Jest runs (random inputs, timing), so there is
  // no single number to match: the test is left out of the exact comparison,
  // as tests with a changing result are. Only a test that always ran
  // assertions under Jest and none under Vitest is still a problem.
  out.varying.push(label);
  if (vitestCount === 0 && jestCounts.every((count) => count > 0)) {
    out.problems.push(
      `${label}: ${jestCounts.join(", ")} assertions ran in Jest, 0 in Vitest`,
    );
  }
}

function compareFloatingFileTotal(
  file: string,
  floating: FloatingAssertionFile,
  jestCounts: readonly number[],
  vitestCount: number,
  out: MutableResult,
  zeroLabels: readonly string[],
  allPassed: boolean,
): void {
  const label = `${file} (${String(floating.calls)} floating assertion calls from line ${String(floating.firstLine)}, file total)`;
  const first = jestCounts[0] ?? 0;
  if (!jestCounts.every((count) => count === first) || vitestCount === first) {
    compareCounts(label, jestCounts, vitestCount, out, zeroLabels);
    return;
  }
  const gain = vitestCount - first;
  if (gain > 0 && gain <= floating.calls && allPassed) {
    out.notes.push(
      `${file}: Vitest counted ${String(gain)} floating assertions that Jest dropped (${String(floating.calls)} floating calls)`,
    );
    return;
  }
  out.problems.push(
    `${label}: ${String(first)} assertions ran in Jest, ${String(vitestCount)} in Vitest`,
  );
}

export function compareAssertionCounts(
  input: AssertionCountInput,
): AssertionCountResult {
  const out: MutableResult = {
    problems: [],
    zero: [],
    varying: [],
    gained: [],
    notes: [],
  };
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const run of input.jest) {
    for (const key of run.keys()) {
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }
  for (const key of input.vitest.keys()) {
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }

  const keysByFileTotal = new Map<string, string[]>();
  const labels = new Map<string, string>();
  const blockedFileTotalFiles = new Set<string>();
  const floatingFiles =
    input.floatingFiles ?? new Map<string, FloatingAssertionFile>();
  const fileTotalFiles = new Set<string>([
    ...input.concurrentFiles,
    ...floatingFiles.keys(),
  ]);
  const projectsWithCounts = new Set<string>();
  for (const key of input.vitest.keys()) {
    const project = input.vitestProjectByKey?.get(key);
    if (project !== undefined) projectsWithCounts.add(project);
  }
  const reportedMissingProjects = new Set<string>();
  for (const key of keys) {
    const parsed = parseKey(key);
    const label = labelFor(parsed);
    labels.set(key, label);
    const fileTotal = fileTotalFiles.has(parsed.file);
    if (input.jest.some((run) => !run.has(key))) {
      out.problems.push(`${label}: no assertion count from Jest`);
      if (fileTotal) blockedFileTotalFiles.add(parsed.file);
      continue;
    }
    if (!input.vitest.has(key)) {
      const project = input.vitestProjectByKey?.get(key);
      if (project !== undefined && !projectsWithCounts.has(project)) {
        if (!reportedMissingProjects.has(project)) {
          out.problems.push(
            `measurement-invalid: assertion counts missing for project ${project}`,
          );
          reportedMissingProjects.add(project);
        }
      } else {
        out.problems.push(`${label}: no assertion count from Vitest`);
      }
      if (fileTotal) blockedFileTotalFiles.add(parsed.file);
      continue;
    }
    if (fileTotal) {
      const rows = keysByFileTotal.get(parsed.file) ?? [];
      rows.push(key);
      keysByFileTotal.set(parsed.file, rows);
      continue;
    }

    const jestCounts = input.jest.map((run) => run.get(key) ?? 0);
    const vitestCount = input.vitest.get(key) ?? 0;
    if (
      vitestCount > 0 &&
      jestCounts.length > 0 &&
      jestCounts.every((count) => count === 0) &&
      input.passedInBoth?.has(key) === true
    ) {
      out.gained.push(label);
      continue;
    }
    compareCounts(label, jestCounts, vitestCount, out);
  }

  for (const file of fileTotalFiles) {
    if (blockedFileTotalFiles.has(file)) continue;
    const fileKeys = keysByFileTotal.get(file) ?? [];
    if (fileKeys.length === 0) continue;
    const sums = input.jest.map((run) =>
      fileKeys.reduce((sum, key) => sum + (run.get(key) ?? 0), 0),
    );
    const vitestSum = fileKeys.reduce(
      (sum, key) => sum + (input.vitest.get(key) ?? 0),
      0,
    );
    const zeroLabels = fileKeys.map((key) => labels.get(key) ?? key);
    if (input.concurrentFiles.has(file)) {
      compareCounts(
        `${file} (concurrent tests, file total)`,
        sums,
        vitestSum,
        out,
        zeroLabels,
      );
      continue;
    }
    const floating = floatingFiles.get(file);
    if (floating === undefined) continue;
    compareFloatingFileTotal(
      file,
      floating,
      sums,
      vitestSum,
      out,
      zeroLabels,
      fileKeys.every((key) => input.passedInBoth?.has(key) === true),
    );
  }

  return out;
}
