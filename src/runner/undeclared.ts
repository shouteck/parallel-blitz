import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

import type { Exec, Plan, RunEnv } from "../contracts/index.js";
import { findUndeclaredPackages } from "../engine/index.js";

import { updateLockfileAndReinstall } from "./package-manager.js";
import type { PackageManager } from "./package-manager.js";

export interface UndeclaredCapture {
  readonly versions: ReadonlyMap<string, string>;
  readonly lockfile: string | null;
  readonly lockfileBytes: Buffer | null;
}

export interface KeptPackage {
  readonly name: string;
  readonly version: string;
}

const LOCKFILE_NAMES = [
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "npm-shrinkwrap.json",
];

function versionMajor(version: string): number | null {
  const match = /^(\d+)\.\d+\.\d+/.exec(version);
  return match === null ? null : Number(match[1]);
}

async function readRootPackageVersion(
  repoRoot: string,
  name: string,
): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(
      join(repoRoot, "node_modules", ...name.split("/"), "package.json"),
      "utf8",
    );
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return null;
    const version = (parsed as Record<string, unknown>)["version"];
    if (typeof version !== "string" || versionMajor(version) === null)
      return null;
    return version;
  } catch {
    return null;
  }
}

// A workspace link, or any symlink to a folder inside the repository, is the
// repository's own code: it can't be lost when Jest leaves. A link that
// resolves inside node_modules itself (pnpm's store symlinks) is the package
// manager's copy of the package, not the repository's code.
async function isRepositoryLink(
  repoRoot: string,
  name: string,
): Promise<boolean> {
  const entry = join(repoRoot, "node_modules", ...name.split("/"));
  try {
    const stat = await lstat(entry);
    if (!stat.isSymbolicLink()) return false;
    const target = await realpath(entry);
    const rel = relative(repoRoot, target);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
    const firstSegment = rel.split(/[\\/]/, 1)[0];
    return firstSegment !== "node_modules";
  } catch {
    return false;
  }
}

/**
 * The plan the selection reads, carrying the installed version of an
 * undeclared @types/node that restoreUndeclared will declare after Jest
 * leaves, so a version below 22 keeps the migration on Vitest 4.
 */
export function withKeptTypesNode(
  plan: Plan,
  capture: UndeclaredCapture,
): Plan {
  const version = capture.versions.get("@types/node");
  return version === undefined
    ? plan
    : { ...plan, keptTypesNodeVersion: version };
}

export async function captureUndeclared(
  repoRoot: string,
): Promise<UndeclaredCapture> {
  const versions = new Map<string, string>();
  for (const name of await findUndeclaredPackages(repoRoot)) {
    if (await isRepositoryLink(repoRoot, name)) continue;
    const version = await readRootPackageVersion(repoRoot, name);
    if (version !== null) versions.set(name, version);
  }
  for (const lockfile of LOCKFILE_NAMES) {
    try {
      const bytes = await readFile(join(repoRoot, lockfile));
      return { versions, lockfile, lockfileBytes: bytes };
    } catch {
      // Try the next conventional lockfile name.
    }
  }
  return { versions, lockfile: null, lockfileBytes: null };
}

async function lostPackages(
  repoRoot: string,
  versions: ReadonlyMap<string, string>,
): Promise<KeptPackage[]> {
  const lost: KeptPackage[] = [];
  for (const [name, version] of versions) {
    const current = await readRootPackageVersion(repoRoot, name);
    const major = current === null ? null : versionMajor(current);
    if (major === null || major !== versionMajor(version)) {
      lost.push({ name, version });
    }
  }
  return lost;
}

function newlineOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function sortedKeys(keys: readonly string[]): boolean {
  for (let index = 1; index < keys.length; index += 1) {
    if ((keys[index - 1] ?? "") >= (keys[index] ?? "")) return false;
  }
  return true;
}

function rowWithVersion(row: string, version: string): string {
  const parsed = /^(\s*"(?:[^"\\]|\\.)*"\s*:\s*)[^,]+?(\s*)$/.exec(row);
  if (parsed === null) {
    throw new Error(
      `package.json devDependencies has a line this migration can't edit safely: ${row.trim()}`,
    );
  }
  return `${parsed[1] ?? ""}"^${version}"${parsed[2] ?? ""}`;
}

function blockEnd(text: string, openBrace: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = openBrace; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\" && inString) {
      escaped = true;
      continue;
    }
    if (character === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (character === "{") depth += 1;
    if (character === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

// topLevelDevDependencies finds the object-opening brace of the
// "devDependencies" key that belongs to the root object: keys nested in
// another object (a "config" block, a publishConfig, anything deeper) are not
// the dependency block.
function topLevelDevDependencies(text: string): number | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\" && inString) {
      escaped = true;
      continue;
    }
    if (character === '"') {
      if (!inString && depth === 1) {
        const keyMatch = /^"((?:[^"\\]|\\.)*)"\s*:\s*\{/.exec(
          text.slice(index),
        );
        if (keyMatch !== null && keyMatch[1] === "devDependencies") {
          return index + keyMatch[0].length - 1;
        }
      }
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (character === "{") depth += 1;
    if (character === "}") depth -= 1;
  }
  return null;
}

// insertIntoDevDependencies edits the block textually: the file's own
// indentation, line endings and trailing newline survive, and no byte outside
// the block moves. New entries are sorted into place when the block is
// sorted, appended in sorted order when it isn't.
export function insertIntoDevDependencies(
  text: string,
  entries: readonly KeptPackage[],
): string {
  const newline = newlineOf(text);
  const topLevel = topLevelDevDependencies(text);
  if (topLevel === null) {
    throw new Error(
      "package.json has no devDependencies block to keep packages in",
    );
  }
  const openBrace = topLevel;
  const closeBrace = blockEnd(text, openBrace);
  if (closeBrace < 0) {
    throw new Error("package.json devDependencies block doesn't close");
  }

  const block = text.slice(openBrace + 1, closeBrace);
  const lines = block.split(/\r?\n/);
  const rows: string[] = [];
  const keys: string[] = [];
  let indent = "";
  for (const line of lines) {
    if (line.trim() === "") continue;
    const entry = /^(\s*)"((?:[^"\\]|\\.)*)"\s*:\s*([^,]+?)\s*(,)?\s*$/.exec(
      line,
    );
    if (entry === null) {
      throw new Error(
        `package.json devDependencies has a line this migration can't edit safely: ${line.trim()}`,
      );
    }
    if (indent === "") indent = entry[1] ?? "";
    rows.push(line.replace(/,\s*$/, ""));
    keys.push(entry[2] ?? "");
  }
  if (indent === "") {
    const topLevel = /\n(\s*)"[^"]+"\s*:/.exec(text);
    indent = `${topLevel?.[1] ?? "  "}  `;
  }

  const additions = [...entries].sort((left, right) =>
    left.name < right.name ? -1 : left.name === right.name ? 0 : 1,
  );
  const sortedBlock = sortedKeys(keys);
  for (const addition of additions) {
    const existing = keys.indexOf(addition.name);
    if (existing >= 0) {
      rows[existing] = rowWithVersion(rows[existing] ?? "", addition.version);
      continue;
    }
    const rendered = `${indent}"${addition.name}": "^${addition.version}"`;
    if (!sortedBlock) {
      rows.push(rendered);
      keys.push(addition.name);
      continue;
    }
    let at = rows.length;
    for (let index = 0; index < keys.length; index += 1) {
      if ((keys[index] ?? "") > addition.name) {
        at = index;
        break;
      }
    }
    rows.splice(at, 0, rendered);
    keys.splice(at, 0, addition.name);
  }

  const closeIndent = /[ \t]*$/.exec(block.split(/\r?\n/).pop() ?? "")?.[0];
  const trailingWhitespace =
    rows.length > 0
      ? (/\r?\n([ \t]*)$/.exec(block)?.[1] ?? closeIndent ?? "")
      : "";
  const inner =
    newline +
    rows
      .map((line, index) => (index + 1 < rows.length ? `${line},` : line))
      .join(newline) +
    newline +
    trailingWhitespace;
  return text.slice(0, openBrace + 1) + inner + text.slice(closeBrace);
}

export interface UndeclaredRestore {
  readonly keptPackages: KeptPackage[];
  readonly lockfileNotices: readonly string[];
}

export async function restoreUndeclared(
  repoRoot: string,
  capture: UndeclaredCapture,
  exec: Exec,
  env: RunEnv,
  manager: PackageManager,
  changedPackageJsons: readonly string[] = [],
): Promise<UndeclaredRestore> {
  if (capture.versions.size === 0) {
    return { keptPackages: [], lockfileNotices: [] };
  }
  const lost = await lostPackages(repoRoot, capture.versions);
  if (lost.length === 0) return { keptPackages: [], lockfileNotices: [] };

  const packagePath = join(repoRoot, "package.json");
  const packageText = await readFile(packagePath, "utf8");
  await writeFile(
    packagePath,
    insertIntoDevDependencies(packageText, lost),
    "utf8",
  );
  if (capture.lockfile !== null && capture.lockfileBytes !== null) {
    await writeFile(join(repoRoot, capture.lockfile), capture.lockfileBytes);
  }
  const lockfileNotices = await updateLockfileAndReinstall(
    repoRoot,
    exec,
    env,
    manager,
    {
      changedPackageJsons: [
        ...new Set([...changedPackageJsons, "package.json"]),
      ],
    },
  );

  const stillLost = await lostPackages(repoRoot, capture.versions);
  if (stillLost.length > 0) {
    throw new Error(
      `packages that only came with Jest are still missing after a reinstall: ${stillLost
        .map((entry) => entry.name)
        .join(", ")}`,
    );
  }
  return { keptPackages: lost, lockfileNotices };
}
