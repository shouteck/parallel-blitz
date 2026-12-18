import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { Refusal } from "../../contracts/index.js";
import type { TestCommand } from "../../contracts/index.js";

export interface CoverageMigration {
  readonly detailed: boolean;
  readonly enabled: boolean | { readonly expression: string };
  readonly provider: "v8" | "istanbul";
  readonly reportsDirectory: string;
  readonly reporter: readonly string[];
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly thresholds: CoverageThresholds | null;
}

const COVERAGE_KEYS = [
  "coverageProvider",
  "coverageDirectory",
  "coverageReporters",
  "collectCoverageFrom",
  "coveragePathIgnorePatterns",
  "coverageThreshold",
];

export interface CollectCoverageWhen {
  readonly declaration: string | null;
  readonly expression: string;
}

function stripRootDir(value: string): string {
  return value.replace(/^<rootDir>\/?/, "");
}

function stringArray(value: unknown): string[] | null {
  if (value === undefined) return null;
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string")
  ) {
    throw new Refusal(
      "unsupported-config",
      "coverage arrays must contain only strings",
    );
  }
  return value as string[];
}

function ignorePatternExclude(pattern: string): string[] {
  if (pattern === "/node_modules/") return [];
  if (/^[A-Za-z0-9_-]+$/.test(pattern)) {
    return [`**/*${pattern}*`, `**/*${pattern}*/**`];
  }
  if (
    pattern.includes("/") &&
    /^[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*$/.test(pattern)
  ) {
    return [`**/*${pattern}*`, `**/*${pattern}*/**`];
  }
  const directory = /^\/([A-Za-z0-9_-]+)\/$/.exec(pattern);
  if (directory !== null) return [`**/${directory[1] ?? pattern}/**`];
  if (pattern === "<rootDir>/node_modules/") return [];
  const rootDirectory =
    /^<rootDir>\/([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)\/$/.exec(pattern);
  if (rootDirectory !== null) return [`${rootDirectory[1] ?? pattern}/**`];
  const wildcardRootDirectory =
    /^<rootDir>\/\.\*\/([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)\/$/.exec(pattern);
  if (wildcardRootDirectory !== null) {
    return [`*/**/${wildcardRootDirectory[1] ?? pattern}/**`];
  }
  const wildcardRootPath =
    /^<rootDir>\/\.\*\/([A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*)\$?$/.exec(
      pattern,
    );
  if (wildcardRootPath !== null) {
    const tail = wildcardRootPath[1] ?? pattern;
    if (pattern.endsWith("$")) return [`*/**/${tail}`];
    return [`*/**/${tail}*`, `*/**/${tail}*/**`];
  }
  const rootPath = /^<rootDir>\/([A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*)$/.exec(
    pattern,
  );
  if (rootPath !== null) {
    return [`${rootPath[1] ?? pattern}*`, `${rootPath[1] ?? pattern}*/**`];
  }
  throw new Refusal(
    "unsupported-config",
    `unsupported coveragePathIgnorePatterns entry: ${pattern}`,
  );
}

/** Whether a coveragePathIgnorePatterns entry has an exact exclude glob. */
export function isTranslatableCoverageIgnorePattern(pattern: string): boolean {
  try {
    ignorePatternExclude(pattern);
    return true;
  } catch (error) {
    if (error instanceof Refusal) return false;
    throw error;
  }
}

export interface CoverageThresholds {
  readonly global: Record<string, number> | null;
  readonly files: Readonly<Record<string, Record<string, number>>>;
}

function thresholdMetrics(
  value: unknown,
  label: string,
): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Refusal("unsupported-config", `${label} must be an object`);
  }
  const out: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (
      !["branches", "functions", "lines", "statements"].includes(key) ||
      typeof entry !== "number" ||
      !Number.isFinite(entry)
    ) {
      throw new Refusal(
        "unsupported-config",
        `unsupported ${label} entry: ${key}`,
      );
    }
    out[key] = entry;
  }
  return out;
}

export function coverageThresholds(
  value: unknown,
  repoRoot?: string,
  rootDir = "",
): CoverageThresholds | null {
  if (value === undefined) return null;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Refusal(
      "unsupported-config",
      "coverageThreshold must be an object",
    );
  }
  const root = value as Record<string, unknown>;
  const keys = Object.keys(root);
  const fileKeys = keys.filter((key) => key !== "global");
  if (fileKeys.length > 0 && keys.includes("global")) {
    throw new Refusal(
      "unsupported-config",
      "coverageThreshold file keys combined with global are unsupported",
    );
  }
  const files: Record<string, Record<string, number>> = {};
  for (const key of fileKeys) {
    if (/[*?[\]{}()!+@]/.test(key)) {
      throw new Refusal(
        "unsupported-config",
        `coverageThreshold glob key is unsupported: ${key}`,
      );
    }
    const withoutRoot = key.replace(/^<rootDir>\/?/, "").replace(/^\.\//, "");
    const relative = path.posix.normalize(
      path.posix.join(rootDir.replace(/^\.\//, ""), withoutRoot),
    );
    if (
      repoRoot === undefined ||
      relative.startsWith("../") ||
      relative === ".." ||
      path.posix.isAbsolute(relative) ||
      !existsSync(path.join(repoRoot, relative))
    ) {
      throw new Refusal(
        "unsupported-config",
        `coverageThreshold key does not name an existing file: ${key}`,
      );
    }
    if (!statSync(path.join(repoRoot, relative)).isFile()) {
      throw new Refusal(
        "unsupported-config",
        `coverageThreshold directory key is unsupported: ${key}`,
      );
    }
    files[relative] = thresholdMetrics(root[key], `coverageThreshold.${key}`);
  }
  return {
    global:
      root.global === undefined
        ? null
        : thresholdMetrics(root.global, "coverageThreshold.global"),
    files,
  };
}

export function coverageMigration(
  raw: Readonly<Record<string, unknown>>,
  testCommand: TestCommand,
  repoRoot?: string,
  collectCoverageWhen: CollectCoverageWhen | null = null,
): CoverageMigration | null {
  const staticCollectCoverage = raw.collectCoverage === true;
  const collectCoverage = staticCollectCoverage || collectCoverageWhen !== null;
  if (
    !testCommand.coverage &&
    testCommand.ciCoverage !== true &&
    !collectCoverage
  ) {
    return null;
  }
  const hasKeys = COVERAGE_KEYS.some((key) => raw[key] !== undefined);
  if (!collectCoverage && !hasKeys) {
    return {
      detailed: false,
      enabled: false,
      provider: "v8",
      reportsDirectory: "coverage",
      reporter: testCommand.coverageReporters ?? [
        "clover",
        "json",
        "lcov",
        "text",
      ],
      include: [],
      exclude: [],
      thresholds: null,
    };
  }
  const include: string[] = [];
  const exclude: string[] = [];
  const from = stringArray(raw.collectCoverageFrom) ?? [];
  for (const entry of from) {
    if (entry.startsWith("!")) exclude.push(stripRootDir(entry.slice(1)));
    else include.push(stripRootDir(entry));
  }
  const ignores = stringArray(raw.coveragePathIgnorePatterns) ?? [];
  for (const pattern of ignores) exclude.push(...ignorePatternExclude(pattern));
  const configReporters = stringArray(raw.coverageReporters);
  return {
    detailed: true,
    enabled:
      collectCoverageWhen !== null
        ? { expression: collectCoverageWhen.expression }
        : staticCollectCoverage,
    provider: raw.coverageProvider === "v8" ? "v8" : "istanbul",
    reportsDirectory:
      typeof raw.coverageDirectory === "string"
        ? stripRootDir(raw.coverageDirectory)
        : "coverage",
    reporter: testCommand.coverageReporters ??
      configReporters ?? ["clover", "json", "lcov", "text"],
    include,
    exclude,
    thresholds: coverageThresholds(
      raw.coverageThreshold,
      repoRoot,
      typeof raw.rootDir === "string" ? raw.rootDir : "",
    ),
  };
}
