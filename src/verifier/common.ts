import type {
  Baseline,
  Exec,
  Plan,
  RunEnv,
  TestId,
  TestKey,
  TestStatus,
} from "../contracts/index.js";
import { Refusal } from "../contracts/index.js";
import { eachTitleScan, type EachTitleEntry } from "./assertions.js";
import {
  canonicalizeTestFrameworkWords,
  canonicalizeTitle,
  normalizeRepoPath,
  readOnlyGitArgs,
  readOnlyGitEnv,
  gateBaselineRef,
} from "./shared.js";

export function testKey(id: TestId): TestKey {
  return JSON.stringify([
    normalizeRepoPath(id.file),
    id.ancestors.map(canonicalizeTitle),
    canonicalizeTitle(id.title),
    id.ordinal,
  ]) as TestKey;
}

export interface ExtractedTestRows {
  readonly tests: Map<TestKey, TestStatus>;
  readonly passingAsserts: ReadonlyMap<TestKey, number>;
  readonly duplicateBaseKeys: ReadonlySet<string>;
  readonly outputByFile: ReadonlyMap<string, string>;
  readonly failingFiles: readonly string[];
}

export function optionalRecord(
  value: unknown,
): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

interface ParsedTestKey {
  readonly file: string;
  readonly ancestors: readonly string[];
  readonly title: string;
  readonly ordinal: number;
  readonly baseKey: string;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function parseKey(key: TestKey): ParsedTestKey | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(key);
  } catch {
    return null;
  }
  if (!isUnknownArray(decoded) || decoded.length !== 4) return null;
  const [file, ancestors, title, ordinal] = decoded;
  if (
    typeof file !== "string" ||
    !Array.isArray(ancestors) ||
    !ancestors.every((part): part is string => typeof part === "string") ||
    typeof title !== "string" ||
    typeof ordinal !== "number" ||
    !Number.isInteger(ordinal) ||
    ordinal < 0
  ) {
    return null;
  }
  return {
    file,
    ancestors,
    title,
    ordinal,
    baseKey: JSON.stringify([file, ancestors, title]),
  };
}

export interface ParityProblem {
  readonly kind:
    | "measurement-invalid"
    | "missing"
    | "added"
    | "count"
    | "status"
    | "ambiguous";
  readonly file: string | null;
  readonly baseKey: string | null;
  readonly text: string;
}

export function parityProblem(
  kind: ParityProblem["kind"],
  baseKey: string | null,
  text: string,
): ParityProblem {
  if (baseKey === null) return { kind, file: null, baseKey, text };
  try {
    const decoded: unknown = JSON.parse(baseKey);
    const file = isUnknownArray(decoded) ? decoded[0] : null;
    return {
      kind,
      file: typeof file === "string" ? file : null,
      baseKey,
      text,
    };
  } catch {
    return { kind, file: null, baseKey, text };
  }
}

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

export function envWithPlan(plan: Plan, env: RunEnv): RunEnv {
  for (const name of Object.keys(plan.testCommand.env)) {
    if (isDeniedTestEnvName(name)) {
      throw new Refusal(
        "unsupported-test-script",
        `unsafe test script environment variable: ${name}`,
      );
    }
  }
  return { env: { ...env.env, ...plan.testCommand.env } };
}

const COVERAGE_VALUE_FLAGS = new Set([
  "--collectCoverageFrom",
  "--coverageDirectory",
  "--coverageProvider",
  "--coverageReporters",
  "--coverageThreshold",
  "--coveragePathIgnorePatterns",
]);

function coverageArgConsumption(
  args: readonly string[],
  index: number,
): "skip-one" | "skip-two" | null {
  const arg = args[index];
  if (arg === undefined) return null;
  const name = optionName(arg);
  if (
    arg === "--coverage" ||
    arg === "--no-coverage" ||
    arg === "--collectCoverage" ||
    arg === "--no-collectCoverage"
  ) {
    return "skip-one";
  }
  if (COVERAGE_VALUE_FLAGS.has(name)) {
    return inlineOptionValue(arg) === null ? "skip-two" : "skip-one";
  }
  if (name.startsWith("--coverage") || name.startsWith("--collectCoverage")) {
    return "skip-one";
  }
  return null;
}

export function behavioralJestArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const consumption = coverageArgConsumption(args, index);
    if (consumption === "skip-one") continue;
    if (consumption === "skip-two") {
      index += 1;
      continue;
    }
    const arg = args[index];
    if (arg === undefined) continue;
    const name = optionName(arg);
    if (NON_BEHAVIORAL_JEST_FLAGS.has(name)) {
      if (
        (name === "--outputFile" || name === "--reporters") &&
        inlineOptionValue(arg) === null
      ) {
        index += 1;
      }
      continue;
    }
    out.push(arg);
  }
  return out;
}

const NON_BEHAVIORAL_JEST_FLAGS = new Set([
  "--verbose",
  "--json",
  "--outputFile",
  "--reporters",
  "--ci",
  "--detectOpenHandles",
]);

export function optionName(arg: string): string {
  const equals = arg.indexOf("=");
  return equals === -1 ? arg : arg.slice(0, equals);
}

export function inlineOptionValue(arg: string): string | null {
  const equals = arg.indexOf("=");
  return equals === -1 ? null : arg.slice(equals + 1);
}

export interface AssertionNotes {
  readonly zero: readonly string[];
  readonly varying: readonly string[];
  readonly gained: readonly string[];
}

export const baselineAssertionRuns = new WeakMap<
  Baseline,
  readonly ReadonlyMap<TestKey, number>[]
>();

export const notesByRun = new WeakMap<VitestRun, AssertionNotes>();

export interface VitestRun {
  exitCode: number | null;
  tests: ReadonlyMap<TestKey, TestStatus>;
  failingFiles: string[];
  outputByFile: ReadonlyMap<string, string>;
}

export interface SnapshotSummary {
  readonly added: number;
  readonly updated: number;
  readonly unmatched: number;
  /** Snapshots that matched; absent when the Vitest JSON doesn't report it. */
  readonly matched?: number;
}

export interface VitestProjectMeasurement {
  readonly name: string;
  readonly root: string;
}

interface VitestMeasurement {
  readonly snapshotSummary?: SnapshotSummary;
  readonly measurementError?: string;
  readonly passingAsserts?: ReadonlyMap<TestKey, number>;
  readonly projects?: readonly VitestProjectMeasurement[];
}

// Snapshot counters and JSON validity are implementation evidence, not part of
// the public VitestRun contract. Associate them by object identity so the
// returned object has exactly the stub shape while checkGates still fails closed.
export const vitestMeasurements = new WeakMap<VitestRun, VitestMeasurement>();

export async function gitShow(
  repoRoot: string,
  file: string,
  exec: Exec,
  env: RunEnv,
): Promise<string | null> {
  // Pre-flight requires a clean worktree, so HEAD is the frozen baseline. A
  // missing git object or git execution failure is measurement-invalid data,
  // not an empty baseline file.
  try {
    const result = await exec.run({
      argv: [
        "git",
        ...readOnlyGitArgs(["show", `${gateBaselineRef()}:./${file}`]),
      ],
      cwd: repoRoot,
      env: readOnlyGitEnv(env).env,
      timeoutMs: 30_000,
    });
    return result.code === 0 && !result.timedOut ? result.stdout : null;
  } catch {
    return null;
  }
}

const EACH_PLACEHOLDER = /(\$[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|\$#)/;

const EACH_FORMAT_PERCENT = /%[#%A-Za-z]/;

export interface EachTemplate {
  readonly json?: readonly boolean[];
  readonly text: string;
  readonly regex: RegExp;
  readonly placeholders: readonly string[];
  readonly literals: readonly string[];
}

export function qualifiesEachTemplate(text: string): boolean {
  return EACH_PLACEHOLDER.test(text) && !EACH_FORMAT_PERCENT.test(text);
}

function escapeRegExpLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function compileEachTemplate(text: string): EachTemplate {
  const placeholders: string[] = [];
  const literals: string[] = [];
  const pattern = text
    .split(EACH_PLACEHOLDER)
    .map((part, index) => {
      if (index % 2 === 1) {
        placeholders.push(part);
        return "([\\s\\S]*?)";
      }
      literals.push(part);
      return escapeRegExpLiteral(part);
    })
    .join("");
  return {
    text,
    regex: new RegExp(`^${pattern}$`),
    placeholders,
    literals,
  };
}

export function percentPToJson(text: string): string {
  return text.replace(/%%|%p/g, (match) => (match === "%p" ? "%j" : match));
}

interface TitlePair {
  readonly kind: string;
  readonly before: string;
  readonly after: string;
}

export function alignTitles(
  before: readonly EachTitleEntry[],
  after: readonly EachTitleEntry[],
): TitlePair[] | null {
  if (before.length !== after.length) return null;
  const pairs: TitlePair[] = [];
  for (const [index, beforeEntry] of before.entries()) {
    const afterEntry = after[index];
    if (afterEntry === undefined || afterEntry.kind !== beforeEntry.kind) {
      return null;
    }
    const rewritten =
      (beforeEntry.kind.endsWith("-template") &&
        beforeEntry.text !== afterEntry.text &&
        percentPToJson(beforeEntry.text) === afterEntry.text) ||
      (beforeEntry.text !== afterEntry.text &&
        canonicalizeTestFrameworkWords(beforeEntry.text) ===
          canonicalizeTestFrameworkWords(afterEntry.text));
    if (afterEntry.text !== beforeEntry.text && !rewritten) return null;
    pairs.push({
      kind: beforeEntry.kind,
      before: beforeEntry.text,
      after: afterEntry.text,
    });
  }
  return pairs;
}

const FORMAT_PLACEHOLDER_TOKENS = new Set([
  "s",
  "d",
  "i",
  "f",
  "j",
  "o",
  "O",
  "p",
  "#",
]);

export function compileFormatTemplate(text: string): EachTemplate | null {
  if (EACH_PLACEHOLDER.test(text)) return null;
  const json: boolean[] = [];
  const placeholders: string[] = [];
  const literals: string[] = [];
  let literal = "";
  let pattern = "";
  const flushLiteral = (): void => {
    literals.push(literal);
    pattern += escapeRegExpLiteral(literal);
    literal = "";
  };
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char !== "%" || index + 1 >= text.length) {
      literal += char;
      index += 1;
      continue;
    }
    const token = text[index + 1] ?? "";
    if (token === "%") {
      literal += "%";
      index += 2;
      continue;
    }
    if (!FORMAT_PLACEHOLDER_TOKENS.has(token)) {
      literal += char;
      index += 1;
      continue;
    }
    flushLiteral();
    json.push(token === "p" || token === "j");
    placeholders.push(`%${token}`);
    pattern += "([\\s\\S]*?)";
    index += 2;
  }
  flushLiteral();
  if (placeholders.length === 0) return null;
  return {
    text,
    regex: new RegExp(`^${pattern}$`),
    placeholders,
    literals,
    json,
  };
}

export interface OrderedTestRow {
  readonly key: TestKey;
  readonly baseKey: string;
  readonly ancestors: readonly string[];
  readonly title: string;
  readonly status: TestStatus;
}

// The tests map iterates in the order extractTests read the runner JSON, so
// per-file row order is report order; pairing never sorts it.
export function fileRowsInReportOrder(
  tests: ReadonlyMap<TestKey, TestStatus>,
  file: string,
): OrderedTestRow[] {
  const rows: OrderedTestRow[] = [];
  for (const [key, status] of tests) {
    const parsed = parseKey(key);
    if (parsed === null || parsed.file !== file) continue;
    rows.push({
      key,
      baseKey: parsed.baseKey,
      ancestors: parsed.ancestors,
      title: parsed.title,
      status,
    });
  }
  return rows;
}

const RUNTIME_INTEGER_CAPTURE = /^-?\d+$/;

function compileRuntimeIntegerTemplate(text: string): EachTemplate | null {
  if (qualifiesEachTemplate(text)) return compileEachTemplate(text);
  return compileFormatTemplate(text);
}

function runtimeIntegerTitlesCompatible(
  template: EachTemplate,
  leftTitle: string,
  rightTitle: string,
): boolean {
  const leftCaptures = templateCaptures(template, leftTitle);
  const rightCaptures = templateCaptures(template, rightTitle);
  if (leftCaptures === null || rightCaptures === null) return false;
  return template.placeholders.every((_, index) => {
    const left = leftCaptures[index] ?? "";
    const right = rightCaptures[index] ?? "";
    return (
      left === right ||
      (RUNTIME_INTEGER_CAPTURE.test(left) &&
        RUNTIME_INTEGER_CAPTURE.test(right))
    );
  });
}

export interface RuntimeIntegerEachPairing {
  /** Right-side (Vitest or later baseline) key to left-side (first baseline) key. */
  readonly pairs: ReadonlyMap<TestKey, TestKey>;
  readonly rows: number;
}

/**
 * Pair rows of one test .each template by report position when the only
 * differing placeholder captures are plain integers. Exact static ancestors
 * are required, both sides must have the same row count in the group, and
 * statuses must match. This is the shared baseline-flaky/per-test-parity
 * rule for values such as Unix timestamps computed while the test is loaded.
 */
export function pairRuntimeIntegerEachRows(input: {
  readonly file: string;
  readonly source: string;
  readonly left: ReadonlyMap<TestKey, TestStatus>;
  readonly right: ReadonlyMap<TestKey, TestStatus>;
}): RuntimeIntegerEachPairing {
  const templates = new Map<string, EachTemplate>();
  for (const entry of eachTitleScan(input.file, input.source)) {
    if (entry.kind !== "test-template" || templates.has(entry.text)) continue;
    const compiled = compileRuntimeIntegerTemplate(entry.text);
    if (compiled !== null) templates.set(entry.text, compiled);
  }
  const groups = new Map<
    string,
    {
      readonly template: EachTemplate;
      left: OrderedTestRow[];
      right: OrderedTestRow[];
    }
  >();
  const assign = (
    rows: readonly OrderedTestRow[],
    side: "left" | "right",
  ): void => {
    for (const row of rows) {
      const matches = [...templates.values()].filter((template) =>
        template.regex.test(row.title),
      );
      if (matches.length !== 1) continue;
      const template = matches[0];
      if (template === undefined) continue;
      const key = JSON.stringify([template.text, row.ancestors]);
      const group = groups.get(key) ?? { template, left: [], right: [] };
      group[side].push(row);
      groups.set(key, group);
    }
  };
  assign(fileRowsInReportOrder(input.left, input.file), "left");
  assign(fileRowsInReportOrder(input.right, input.file), "right");

  const pairs = new Map<TestKey, TestKey>();
  let pairedRows = 0;
  for (const group of groups.values()) {
    if (group.left.length !== group.right.length) continue;
    for (let index = 0; index < group.left.length; index += 1) {
      const left = group.left[index];
      const right = group.right[index];
      if (left === undefined || right === undefined) continue;
      if (left.status !== right.status || left.title === right.title) continue;
      if (
        !runtimeIntegerTitlesCompatible(group.template, left.title, right.title)
      ) {
        continue;
      }
      pairs.set(right.key, left.key);
      pairedRows += 1;
    }
  }
  return { pairs, rows: pairedRows };
}

export function templateCaptures(
  template: EachTemplate,
  title: string,
): readonly string[] | null {
  const match = template.regex.exec(title);
  return match === null ? null : match.slice(1);
}
