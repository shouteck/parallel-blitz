import { promises as fs } from "node:fs";
import path from "node:path";
import { ScriptKind } from "typescript";
import type { Plan } from "../../../contracts/index.js";
import { readTextIfExists } from "../fs-utils.js";

export const VITEST_VERSION = "5.1.2";
/** Installed instead of VITEST_VERSION when the project cannot take Vitest 5. */
export const VITEST_V4_VERSION = "4.1.12";
/** Vitest 5 needs `vite` as a peer; added when the project has none. */
export const VITE_PEER_VERSION = "8.4.4";

// test/it/describe (with Jest's f/x aliases and chained modifiers such as
// .only or .skip) followed by .each or .for, in call or tagged-template form.
const EACH_TITLE_CALL =
  /\b(?:[fx]?(?:it|describe)|x?test)(?:\s*\.\s*(?:only|skip|concurrent|sequential|shuffle|fails|todo))*\s*\.\s*(?:each|for)\s*[(`]/u;

/**
 * Whether any of the test files calls .each or .for on test, it or describe.
 * Their titles interpolate row values, which Vitest 5 truncates by default.
 */
export async function testFilesCallEach(
  root: string,
  files: readonly string[],
): Promise<boolean> {
  for (const file of files) {
    const source = await readTextIfExists(path.join(root, file));
    if (source !== null && EACH_TITLE_CALL.test(source)) return true;
  }
  return false;
}

export function quote(value: string): string {
  return JSON.stringify(value);
}

export function normalizeEnvironment(environment: string): string {
  if (environment === "jest-environment-jsdom" || environment === "jsdom") {
    return "jsdom";
  }
  if (environment === "jest-environment-node" || environment === "node") {
    return "node";
  }
  return environment;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const REFERENCE_SCAN_LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

export async function listReferenceScanFiles(
  repoRoot: string,
): Promise<string[]> {
  const files: string[] = [];

  async function walk(directory: string, relative: string): Promise<void> {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") {
        continue;
      }
      const entryRelative =
        relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(path.join(directory, entry.name), entryRelative);
      } else if (entry.isFile() && !REFERENCE_SCAN_LOCKFILES.has(entry.name)) {
        files.push(entryRelative);
      }
    }
  }

  await walk(repoRoot, "");
  return files.sort();
}

const JEST_EXTENDED_IMPORT_PATTERN =
  /\bimport(?:\s+type)?(?:\s+[^"';]+?\s+from)?\s*["']jest-extended(?:\/all)?["']/u;

const JEST_TYPES_REFERENCE_PATTERN =
  /^\s*\/\/\/\s*<reference\s+types=["']jest(?:-extended)?["']\s*\/>/mu;

const JEST_TYPES_SCAN_FILE_PATTERN = /\.(?:m|c)?ts$/u;

export async function jestTypesReferenceOutsideMigration(
  repoRoot: string,
  plan: Plan,
  filesRemovedByMigration: ReadonlySet<string>,
): Promise<string | null> {
  const rewrittenByMigration = new Set<string>(filesRemovedByMigration);
  for (const files of [
    plan.editable.tests,
    plan.editable.setup,
    plan.editable.config,
    plan.editable.meta,
    plan.editable.snapshots,
  ]) {
    for (const relative of files) rewrittenByMigration.add(relative);
  }
  for (const relative of await listReferenceScanFiles(repoRoot)) {
    if (
      !JEST_TYPES_SCAN_FILE_PATTERN.test(relative) ||
      rewrittenByMigration.has(relative)
    ) {
      continue;
    }
    const text = await readTextIfExists(path.join(repoRoot, relative));
    if (
      text !== null &&
      (JEST_EXTENDED_IMPORT_PATTERN.test(text) ||
        JEST_TYPES_REFERENCE_PATTERN.test(text))
    ) {
      return relative;
    }
  }
  return null;
}

export function packageJsonHasDependency(
  packageJson: Record<string, unknown>,
  packageName: string,
): boolean {
  return ["dependencies", "devDependencies"].some((key) => {
    const dependencies = packageJson[key];
    return (
      isRecord(dependencies) &&
      Object.prototype.hasOwnProperty.call(dependencies, packageName)
    );
  });
}

export function packageJsonDependencyVersion(
  packageJson: Record<string, unknown>,
  packageName: string,
): string | null {
  for (const key of ["dependencies", "devDependencies"]) {
    const dependencies = packageJson[key];
    if (
      isRecord(dependencies) &&
      typeof dependencies[packageName] === "string"
    ) {
      return dependencies[packageName];
    }
  }
  return null;
}

function sourceUsesJsdomEnvironmentDocblock(source: string): boolean {
  return /@(?:jest|vitest)-environment\s+jsdom\b/u.test(source);
}

export async function planUsesJsdomEnvironmentDocblock(
  repoRoot: string,
  plan: Plan,
): Promise<boolean> {
  for (const relative of [...plan.editable.tests, ...plan.editable.setup]) {
    const source = await readTextIfExists(path.join(repoRoot, relative));
    if (source !== null && sourceUsesJsdomEnvironmentDocblock(source)) {
      return true;
    }
  }
  return false;
}

export function scriptKindFor(file: string): ScriptKind | null {
  switch (path.posix.extname(file)) {
    case ".ts":
    case ".mts":
    case ".cts":
      return ScriptKind.TS;
    case ".tsx":
      return ScriptKind.TSX;
    case ".js":
    case ".mjs":
    case ".cjs":
    case ".snap":
      return ScriptKind.JS;
    case ".jsx":
      return ScriptKind.JSX;
    default:
      return null;
  }
}
