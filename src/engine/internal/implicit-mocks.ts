import { isBuiltin } from "node:module";
import path from "node:path";
import { Refusal } from "../../contracts/index.js";
import { normalizeRelativePath } from "./fs-utils.js";

const MOCK_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);
export interface ImplicitMock {
  readonly specifier: string;
  readonly file: string;
  readonly rootMocksDirectory: boolean;
}

function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : (parts[0] ?? specifier);
}

function dependencyNames(packageJson: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  for (const key of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const value = packageJson[key];
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      for (const name of Object.keys(value)) names.add(name);
    }
  }
  return names;
}

function mockSpecifier(file: string): string | null {
  const normalized = normalizeRelativePath(file);
  const match = /(?:^|\/)__mocks__\/(.+)$/u.exec(normalized);
  if (match === null) return null;
  const rest = match[1] ?? "";
  if (rest.endsWith(".d.ts")) return null;
  const extension = path.posix.extname(rest);
  if (!MOCK_EXTENSIONS.has(extension)) return null;
  let specifier = rest.slice(0, -extension.length);
  if (specifier.endsWith("/index")) {
    specifier = specifier.slice(0, -"/index".length);
  }
  return specifier === "" ? null : specifier;
}

export function discoverImplicitMocks(
  files: readonly string[],
  packageJson: Record<string, unknown>,
  jestRaw: Readonly<Record<string, unknown>>,
): ImplicitMock[] {
  const rootsValue = jestRaw.roots;
  const roots =
    rootsValue === undefined
      ? [typeof jestRaw.rootDir === "string" ? jestRaw.rootDir : "."]
      : Array.isArray(rootsValue) &&
          rootsValue.every((x) => typeof x === "string")
        ? rootsValue
        : null;
  if (roots === null)
    throw new Refusal("unsupported-config", "roots entries must be strings");
  const rootDir = normalizeRelativePath(
    typeof jestRaw.rootDir === "string" ? jestRaw.rootDir : ".",
  ).replace(/\/+$/u, "");
  const resolveRoot = (root: string): string => {
    const normalized = normalizeRelativePath(root).replace(/\/+$/u, "");
    if (normalized === "<rootDir>") return rootDir;
    if (normalized.startsWith("<rootDir>/")) {
      const rest = normalized.slice("<rootDir>/".length);
      return normalizeRelativePath(
        rootDir === "" || rootDir === "." ? rest : `${rootDir}/${rest}`,
      ).replace(/\/+$/u, "");
    }
    return normalized;
  };
  const normalizedRoots = roots.map(resolveRoot);
  const mapperTargets = new Set(
    Object.values(jestRaw.moduleNameMapper ?? {})
      .filter((x): x is string => typeof x === "string")
      .map((x) => resolveRoot(x)),
  );

  if (jestRaw.automock === true) {
    throw new Refusal(
      "unsupported-config",
      "Jest automock is not supported with implicit module mocks",
    );
  }
  const dependencies = dependencyNames(packageJson);
  const mocks = new Map<string, ImplicitMock>();
  for (const file of files) {
    const normalized = normalizeRelativePath(file);
    const specifier = mockSpecifier(normalized);
    if (specifier === null || isBuiltin(specifier)) continue;
    const pkg = packageName(specifier);
    if (!dependencies.has(pkg)) continue;
    if (
      !normalizedRoots.some(
        (root) =>
          root === "" ||
          root === "." ||
          normalized === root ||
          normalized.startsWith(`${root}/`),
      )
    )
      continue;
    if (mapperTargets.has(normalized)) continue;
    const existing = mocks.get(specifier);
    if (existing !== undefined && existing.file !== normalized) {
      throw new Refusal(
        "unsupported-config",
        `multiple manual mocks resolve to ${specifier}`,
      );
    }
    mocks.set(specifier, {
      specifier,
      file: normalized,
      rootMocksDirectory: normalized.startsWith("__mocks__/"),
    });
  }
  const discovered = [...mocks.values()].sort((a, b) =>
    a.specifier.localeCompare(b.specifier),
  );
  if (
    discovered.length > 0 &&
    Array.isArray(jestRaw.modulePathIgnorePatterns) &&
    jestRaw.modulePathIgnorePatterns.length > 0
  ) {
    throw new Refusal(
      "unsupported-config",
      "modulePathIgnorePatterns with implicit mocks is not supported",
    );
  }
  if (files.includes("vitest.mocks.mjs")) {
    throw new Refusal("unsupported-config", "vitest.mocks.mjs already exists");
  }
  return discovered;
}

export function implicitMocksFile(mocks: readonly ImplicitMock[]): string {
  const lines = ['import { vi } from "vitest";', ""];
  for (const mock of mocks) {
    if (mock.rootMocksDirectory) {
      lines.push(`vi.mock(${JSON.stringify(mock.specifier)});`);
    } else {
      lines.push(
        `vi.mock(${JSON.stringify(mock.specifier)}, () => import("./${mock.file}"));`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}
