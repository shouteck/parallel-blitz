import { isAbsolute, relative, resolve } from "node:path";

export function insideRepo(repoRoot: string, file: string): string {
  const root = resolve(repoRoot);
  const absolute = resolve(root, file);
  const rel = relative(root, absolute);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`refusing to access outside the repository: ${file}`);
  }
  return absolute;
}
