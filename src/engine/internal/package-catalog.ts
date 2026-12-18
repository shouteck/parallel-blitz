import { existsSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

import { toPosixPath } from "./fs-utils.js";
import { matchesGlob } from "./glob.js";
import {
  isRootOnlyWorkspacePattern,
  normalizeWorkspacePattern,
  pnpmWorkspacePackagePatterns,
} from "./pnpm-workspace.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function workspaceYamlPath(start: string): string | null {
  let current = path.resolve(start);
  for (;;) {
    const candidate = path.join(current, "pnpm-workspace.yaml");
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

const SKIPPED_WORKSPACE_DIRECTORIES = new Set([".git", "node_modules"]);

export const VITEST_FLOOR_VERSION = "3.2.4";
export const VITEST_NODE18_VERSION = "3.1.4";
export const VITEST_MOCK_EXTENDED_V3_VERSION = "3.1.1";
export const VITEST_MOCK_EXTENDED_V4_VERSION = "6.0.1";

const VITEST_FLOOR_MAJOR = 3;

export function vitestRangeMajor(range: string): number | null {
  const match = /^(?:(?:\^|~)|>=)?(\d+)/.exec(range.trim());
  if (match === null) return null;
  const major = Number.parseInt(match[1] ?? "", 10);
  return Number.isSafeInteger(major) ? major : null;
}

function lowestOfVersion(
  text: string,
  above: boolean,
): readonly [number, number, number] | null {
  const match =
    /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:-[0-9A-Za-z.-]+)?$/i.exec(
      text,
    );
  if (match === null) return null;
  const parts = [match[1], match[2], match[3]].map((part) =>
    part === undefined || /^[x*]$/i.test(part) ? null : Number(part),
  );
  const [major, minor, patch] = parts as [number, number | null, number | null];
  if (!above) return [major, minor ?? 0, patch ?? 0];
  if (patch !== null && minor !== null) return [major, minor, patch + 1];
  if (minor !== null) return [major, minor + 1, 0];
  return [major + 1, 0, 0];
}

function compareTriples(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/**
 * Lowest version an npm dependency range admits, or null when it cannot be
 * read or admits any version (`*`, `x`, `latest`, a protocol such as
 * `workspace:`). An alternative with only an upper bound starts at 0.0.0.
 */
export function rangeLowestVersion(
  range: string,
): readonly [number, number, number] | null {
  let lowest: readonly [number, number, number] | null = null;
  for (const alternative of range.split("||")) {
    const trimmed = alternative.trim();
    if (trimmed === "" || /^[x*]$/i.test(trimmed)) return null;
    const hyphen = /^(\S+)\s+-\s+\S+$/.exec(trimmed);
    const tokens =
      hyphen !== null
        ? [hyphen[1] ?? ""]
        : trimmed.replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/\s+/);
    let floor: readonly [number, number, number] = [0, 0, 0];
    for (const token of tokens) {
      const comparator = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token);
      if (comparator === null) return null;
      const operator = comparator[1] ?? "";
      const version = lowestOfVersion(comparator[2] ?? "", operator === ">");
      if (version === null) return null;
      if (operator === "<" || operator === "<=") continue;
      if (compareTriples(version, floor) > 0) floor = version;
    }
    if (lowest === null || compareTriples(floor, lowest) < 0) lowest = floor;
  }
  return lowest;
}

function vitestRangeAtFloor(range: string): string | null {
  const major = vitestRangeMajor(range);
  if (major === null) return null;
  if (major >= VITEST_FLOOR_MAJOR) return range;
  const trimmed = range.trim();
  const prefix = trimmed.startsWith("^")
    ? "^"
    : trimmed.startsWith("~")
      ? "~"
      : "";
  return `${prefix}${VITEST_FLOOR_VERSION}`;
}

function workspacePackageDirectories(
  workspaceRoot: string,
  patterns: readonly string[],
): string[] {
  const positive = patterns.filter((pattern) => !pattern.startsWith("!"));
  const negative = patterns
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => normalizeWorkspacePattern(pattern.slice(1)));
  if (positive.length === 0) return [];
  const matches = (relativeDir: string): boolean =>
    positive.some((pattern) => matchesGlob(relativeDir, pattern)) &&
    !negative.some((pattern) => matchesGlob(relativeDir, pattern));
  const directories: string[] = [];

  function walk(directory: string): void {
    const relativeDir = toPosixPath(path.relative(workspaceRoot, directory));
    if (
      relativeDir !== "" &&
      matches(relativeDir) &&
      existsSync(path.join(directory, "package.json"))
    ) {
      directories.push(directory);
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        SKIPPED_WORKSPACE_DIRECTORIES.has(entry.name)
      ) {
        continue;
      }
      walk(path.join(directory, entry.name));
    }
  }

  walk(workspaceRoot);
  return directories;
}

function vitestRangesInPackage(packageJsonPath: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  const ranges: string[] = [];
  for (const field of ["devDependencies", "dependencies"]) {
    const dependencies = parsed[field];
    if (!isRecord(dependencies)) continue;
    const range = dependencies.vitest;
    if (typeof range === "string") ranges.push(range);
  }
  return ranges;
}

export function workspaceVitestRange(repoRoot: string): string | null {
  const workspacePath = workspaceYamlPath(repoRoot);
  if (workspacePath === null) return null;
  const workspaceRoot = path.dirname(workspacePath);
  const packageRoot = path.resolve(repoRoot);
  if (workspaceRoot === packageRoot) return null;
  let workspaceText: string;
  let parsed: unknown;
  try {
    workspaceText = readFileSync(workspacePath, "utf8");
    parsed = parseYaml(workspaceText);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const catalog = parsed.catalog;
  if (isRecord(catalog) && typeof catalog.vitest === "string") {
    const catalogRange = vitestRangeAtFloor(catalog.vitest);
    if (catalogRange === null) return null;
    return catalogRange === catalog.vitest ? "catalog:" : catalogRange;
  }
  const patterns = pnpmWorkspacePackagePatterns(workspaceText)
    .filter((pattern) => !isRootOnlyWorkspacePattern(pattern))
    .map(normalizeWorkspacePattern)
    .filter((pattern) => pattern.length > 0);
  const ranges = new Set<string>();
  for (const directory of workspacePackageDirectories(
    workspaceRoot,
    patterns,
  )) {
    if (path.resolve(directory) === packageRoot) continue;
    for (const range of vitestRangesInPackage(
      path.join(directory, "package.json"),
    )) {
      if (!range.startsWith("catalog:") && !range.startsWith("workspace:")) {
        ranges.add(range);
      }
    }
  }
  if (ranges.size !== 1) return null;
  const range = [...ranges][0];
  return range === undefined ? null : vitestRangeAtFloor(range);
}

export function resolveCatalogRange(
  repoRoot: string,
  packageName: string,
  range: string,
): string {
  if (!range.startsWith("catalog:")) return range;
  const workspacePath = workspaceYamlPath(repoRoot);
  if (workspacePath === null) return range;
  let parsed: unknown;
  try {
    parsed = parseYaml(readFileSync(workspacePath, "utf8"));
  } catch {
    return range;
  }
  if (!isRecord(parsed)) return range;
  const catalogName = range.slice("catalog:".length);
  const catalog =
    catalogName === "" || catalogName === "default"
      ? parsed.catalog
      : isRecord(parsed.catalogs)
        ? parsed.catalogs[catalogName]
        : undefined;
  if (!isRecord(catalog)) return range;
  const resolved = catalog[packageName];
  return typeof resolved === "string" ? resolved : range;
}
