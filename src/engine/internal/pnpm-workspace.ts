import { parse as parseYaml } from "yaml";

import { normalizeRelativePath } from "./fs-utils.js";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

export function normalizeWorkspacePattern(pattern: string): string {
  let normalized = normalizeRelativePath(pattern.trim());
  while (normalized.endsWith("/") && normalized.length > 1) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export function isRootOnlyWorkspacePattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  return trimmed === "." || trimmed === "./";
}

export function pnpmWorkspacePackagePatterns(text: string): string[] {
  const decoded = asRecord(parseYaml(text) as unknown);
  return stringList(decoded?.packages);
}

export function hasNonRootWorkspacePattern(
  patterns: readonly string[],
): boolean {
  return patterns.some((pattern) => !isRootOnlyWorkspacePattern(pattern));
}

export function pnpmWorkspaceDeclaresPackages(text: string): boolean {
  return hasNonRootWorkspacePattern(pnpmWorkspacePackagePatterns(text));
}
