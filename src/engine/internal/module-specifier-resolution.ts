import path from "node:path";
import { normalizeRelativePath, toPosixPath } from "./fs-utils.js";
import { resolveRelativeImport } from "./test-import-guard.js";

export type ModuleSpecifierResolver = (
  fromFile: string,
  specifier: string,
) => string | null;

function normalizedRootDir(rootDir: string): string {
  const withoutToken = rootDir.replace(/^<rootDir>\/?/, "");
  const normalized = normalizeRelativePath(path.posix.normalize(withoutToken));
  return normalized === "." ? "" : normalized.replace(/\/+$/, "");
}

function insideRepo(relative: string): boolean {
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith("../") &&
    !path.posix.isAbsolute(relative)
  );
}

function resolveRepoFile(
  relative: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const normalized = normalizeRelativePath(path.posix.normalize(relative));
  if (!insideRepo(normalized)) return null;
  return resolveRelativeImport("package.json", `./${normalized}`, fileSet);
}

function resolveMappedReplacement(
  repoRoot: string,
  rootDir: string,
  replacement: string,
  fileSet: ReadonlySet<string>,
): string | null {
  if (replacement === "<rootDir>" || replacement.startsWith("<rootDir>/")) {
    const rest = replacement.slice("<rootDir>".length).replace(/^\/+/, "");
    return resolveRepoFile(path.posix.join(rootDir, rest), fileSet);
  }
  if (replacement.startsWith("./") || replacement.startsWith("../")) {
    return resolveRepoFile(path.posix.join(rootDir, replacement), fileSet);
  }
  if (path.isAbsolute(replacement)) {
    const relative = toPosixPath(path.relative(repoRoot, replacement));
    return insideRepo(relative) ? resolveRepoFile(relative, fileSet) : null;
  }
  return null;
}

export function createJestModuleSpecifierResolver(
  repoRoot: string,
  rootDir: string,
  moduleNameMapper: Readonly<Record<string, unknown>>,
  fileSet: ReadonlySet<string>,
): ModuleSpecifierResolver {
  const mapperEntries = Object.entries(moduleNameMapper).flatMap(
    ([key, value]) => {
      if (typeof value !== "string") return [];
      try {
        return [[new RegExp(key), value] as const];
      } catch {
        return [];
      }
    },
  );
  const normalizedRoot = normalizedRootDir(rootDir);
  return (fromFile, specifier) => {
    try {
      for (const [regex, value] of mapperEntries) {
        if (!regex.test(specifier)) continue;
        const replacement = specifier.replace(regex, value);
        return resolveMappedReplacement(
          repoRoot,
          normalizedRoot,
          replacement,
          fileSet,
        );
      }
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        return resolveRelativeImport(fromFile, specifier, fileSet);
      }
    } catch {
      return null;
    }
    return null;
  };
}
