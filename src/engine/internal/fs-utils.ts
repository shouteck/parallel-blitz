import { promises as fs } from "node:fs";
import path from "node:path";

const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
]);

export function toPosixPath(value: string): string {
  return value.split(path.sep).join("/").replace(/\\/g, "/");
}

export function normalizeRelativePath(value: string): string {
  return toPosixPath(value).replace(/^\.\//, "");
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readTextIfExists(
  filePath: string,
): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function listFilesRecursive(repoRoot: string): Promise<string[]> {
  const out: string[] = [];

  async function walk(directory: string, relative: string): Promise<void> {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const entryRelative =
        relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name)) {
          await walk(path.join(directory, entry.name), entryRelative);
        }
      } else if (entry.isFile()) {
        out.push(entryRelative);
      }
    }
  }

  await walk(repoRoot, "");
  return out.sort();
}

export async function writeTextIfChanged(
  filePath: string,
  contents: string,
): Promise<boolean> {
  const existing = await readTextIfExists(filePath);
  if (existing === contents) {
    return false;
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, contents, "utf8");
  return true;
}

export async function removeIfExists(filePath: string): Promise<boolean> {
  try {
    await fs.unlink(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export function detectIndent(text: string): string {
  const match = /^{\r?\n(\s+)"/.exec(text);
  return match?.[1] ?? "  ";
}
