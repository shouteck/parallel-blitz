import path from "node:path";
import type {
  JestProjectMigration,
  Plan,
  TestCommand,
} from "../../../contracts/index.js";
import { Refusal } from "../../../contracts/index.js";
import { normalizeRelativePath, readTextIfExists } from "../fs-utils.js";
import { readJestConfig, type JestConfigInfo } from "../jest-config.js";
import { assertJestConfigKeysSupported } from "../jest-config-keys.js";
import { isSupportedModuleNameMapperEntry } from "../module-name-mapper.js";
import { tsconfigHasJestTypes } from "../tsconfig-rewrite.js";
import {
  assertExactTestSelection,
  selectsTestFile,
} from "../test-selection.js";
import { findNonTestImportersOfTests } from "../test-import-guard.js";
import {
  configGapRows,
  isRecord,
  isRootTsconfig,
  isTsconfigFile,
  LOCKFILES,
  resolveConfiguredFile,
} from "./common.js";

function projectDirectory(value: string): string | null {
  let directory = value;
  if (directory.startsWith("<rootDir>")) {
    directory = directory.slice("<rootDir>".length).replace(/^\/+/, "");
  }
  if (directory.startsWith("./")) directory = directory.slice(2);
  directory = normalizeRelativePath(directory).replace(/\/+$/u, "");
  if (
    directory === "" ||
    directory === "." ||
    directory === ".." ||
    directory.startsWith("../") ||
    path.posix.isAbsolute(directory)
  ) {
    return null;
  }
  return directory;
}

async function findDirectoryJestConfig(
  repoRoot: string,
  directory: string,
): Promise<string | null> {
  for (const name of [
    "jest.config.js",
    "jest.config.cjs",
    "jest.config.mjs",
    "jest.config.ts",
    "jest.config.json",
  ]) {
    const candidate = `${directory}/${name}`;
    if ((await readTextIfExists(path.join(repoRoot, candidate))) !== null) {
      return candidate;
    }
  }
  const manifest = `${directory}/package.json`;
  const text = await readTextIfExists(path.join(repoRoot, manifest));
  if (text !== null) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (isRecord(parsed.jest)) return manifest;
    } catch {
      return null;
    }
  }
  return null;
}

export function inlineProjectConfig(
  raw: Readonly<Record<string, unknown>>,
  jestVersion: string | null = null,
): JestConfigInfo {
  return {
    source: "package",
    configPath: null,
    environment:
      typeof raw.testEnvironment === "string" ? raw.testEnvironment : "node",
    setupFiles: Array.isArray(raw.setupFiles)
      ? raw.setupFiles.filter((x): x is string => typeof x === "string")
      : typeof raw.setupFiles === "string"
        ? [raw.setupFiles]
        : [],
    setupFilesAfterEnv: Array.isArray(raw.setupFilesAfterEnv)
      ? raw.setupFilesAfterEnv.filter((x): x is string => typeof x === "string")
      : typeof raw.setupFilesAfterEnv === "string"
        ? [raw.setupFilesAfterEnv]
        : [],
    testMatch: Array.isArray(raw.testMatch)
      ? raw.testMatch.filter((x): x is string => typeof x === "string")
      : typeof raw.testMatch === "string"
        ? [raw.testMatch]
        : [],
    testRegex: Array.isArray(raw.testRegex)
      ? raw.testRegex.filter((x): x is string => typeof x === "string")
      : typeof raw.testRegex === "string"
        ? [raw.testRegex]
        : [],
    testPathIgnorePatterns: Array.isArray(raw.testPathIgnorePatterns)
      ? raw.testPathIgnorePatterns.filter(
          (x): x is string => typeof x === "string",
        )
      : [],
    modulePathIgnorePatterns: Array.isArray(raw.modulePathIgnorePatterns)
      ? raw.modulePathIgnorePatterns.filter(
          (x): x is string => typeof x === "string",
        )
      : [],
    roots: Array.isArray(raw.roots)
      ? raw.roots.filter((x): x is string => typeof x === "string")
      : [],
    moduleFileExtensions: Array.isArray(raw.moduleFileExtensions)
      ? raw.moduleFileExtensions.filter(
          (x): x is string => typeof x === "string",
        )
      : [],
    moduleDirectories: Array.isArray(raw.moduleDirectories)
      ? raw.moduleDirectories.filter((x): x is string => typeof x === "string")
      : [],
    modulePaths: Array.isArray(raw.modulePaths)
      ? raw.modulePaths.filter((x): x is string => typeof x === "string")
      : [],
    jestVersion,
    moduleNameMapper: isRecord(raw.moduleNameMapper)
      ? raw.moduleNameMapper
      : {},
    rootDir: ".",
    usesGlobals: raw.globals !== false,
    collectCoverageWhen: null,
    raw,
    gaps: [],
  };
}

interface PlannedProjectConfig {
  readonly migration: JestProjectMigration;
  readonly config: JestConfigInfo;
  readonly name: string;
}

export async function planJestProjectsMigration(
  repoRoot: string,
  packageJson: Record<string, unknown>,
  files: readonly string[],
  fileSet: ReadonlySet<string>,
  rootTsconfigs: readonly string[],
  parsedTestCommand: TestCommand,
  config: JestConfigInfo,
  options?: {
    ciCoverage?: boolean;
    minCiNodeMajor?: number;
    nodeBelowVitest5?: string;
    evaluateComputedConfigs?: boolean;
  },
): Promise<Plan> {
  if (options?.minCiNodeMajor === 18) {
    throw new Refusal(
      "unsupported-config",
      "CI tests Node 18 and the migration needs Vitest 3.2+ (test.projects)",
    );
  }
  const rawProjects = config.raw.projects;
  if (!Array.isArray(rawProjects) || rawProjects.length === 0) {
    throw new Refusal(
      "unsupported-config",
      "Jest projects must be a non-empty array",
    );
  }
  for (const key of Object.keys(config.raw)) {
    if (key !== "projects") {
      throw new Refusal(
        "unsupported-config",
        `root-level Jest config key cannot be applied to every project: ${key}`,
      );
    }
  }

  const planned: PlannedProjectConfig[] = [];
  const names = new Set<string>();
  for (const [index, entry] of rawProjects.entries()) {
    if (typeof entry === "string") {
      const directory = projectDirectory(entry);
      if (directory === null) {
        throw new Refusal(
          "unsupported-config",
          `unsupported Jest project path: ${entry}`,
        );
      }
      const configPath = await findDirectoryJestConfig(repoRoot, directory);
      if (configPath === null) {
        throw new Refusal(
          "unsupported-config",
          `Jest project ${entry} has no Jest config`,
        );
      }
      const projectConfig = configPath.endsWith("package.json")
        ? inlineProjectConfig(
            ((
              JSON.parse(
                (await readTextIfExists(path.join(repoRoot, configPath))) ??
                  "{}",
              ) as Record<string, unknown>
            ).jest ?? {}) as Record<string, unknown>,
          )
        : await readJestConfig(repoRoot, configPath, {
            allowNestedRootDir: true,
          });
      if (configPath.endsWith("package.json")) {
        const withRoot = { ...projectConfig, rootDir: directory, configPath };
        planned.push({
          migration: {
            kind: "directory",
            directory,
            configPath,
            vitestConfigPath: `${directory}/vitest.config.mjs`,
          },
          config: withRoot,
          name:
            typeof projectConfig.raw.displayName === "string"
              ? projectConfig.raw.displayName
              : directory,
        });
      } else {
        planned.push({
          migration: {
            kind: "directory",
            directory,
            configPath,
            vitestConfigPath: `${directory}/vitest.config.mjs`,
          },
          config: projectConfig,
          name:
            typeof projectConfig.raw.displayName === "string"
              ? projectConfig.raw.displayName
              : directory,
        });
      }
    } else if (isRecord(entry)) {
      if (entry.projects !== undefined) {
        throw new Refusal(
          "unsupported-config",
          "nested Jest projects are out of scope",
        );
      }
      const projectConfig = inlineProjectConfig(entry, config.jestVersion);
      const fallback = `project-${String(index + 1)}`;
      planned.push({
        migration: { kind: "inline", index, config: entry },
        config: projectConfig,
        name:
          typeof entry.displayName === "string" ? entry.displayName : fallback,
      });
    } else {
      throw new Refusal(
        "unsupported-config",
        "Jest projects entries must be directories or inline objects",
      );
    }
    const name = planned[planned.length - 1]?.name;
    if (name === undefined) {
      throw new Error("Jest project planning produced no project");
    }
    if (names.has(name)) {
      throw new Refusal(
        "unsupported-config",
        `two Jest projects resolve to the Vitest project name ${name}`,
      );
    }
    names.add(name);
  }

  const tests = new Set<string>();
  const setup = new Set<string>();
  const configFiles = new Set<string>(["vitest.config.mjs"]);
  const meta = new Set<string>(["package.json"]);
  if (config.configPath !== null && config.configPath !== "package.json")
    configFiles.add(config.configPath);
  for (const project of planned) {
    assertJestConfigKeysSupported(project.config.raw, {
      rootDir: project.config.rootDir,
    });
    for (const [key, value] of Object.entries(
      project.config.moduleNameMapper,
    )) {
      if (!isSupportedModuleNameMapperEntry(key, value)) {
        throw new Refusal(
          "unsupported-config",
          `moduleNameMapper entry is not a plain alias: ${key}`,
        );
      }
    }
    assertExactTestSelection(project.config, files);
    for (const test of files.filter((file) =>
      selectsTestFile(file, project.config),
    ))
      tests.add(test);
    for (const configured of [
      ...project.config.setupFiles,
      ...project.config.setupFilesAfterEnv,
    ]) {
      const resolved = resolveConfiguredFile(
        repoRoot,
        project.config.rootDir,
        configured,
      );
      if (resolved !== null && fileSet.has(resolved)) setup.add(resolved);
    }
    if (project.migration.kind === "directory") {
      configFiles.add(project.migration.configPath);
      configFiles.add(project.migration.vitestConfigPath);
      const manifest = `${project.migration.directory}/package.json`;
      if (fileSet.has(manifest)) meta.add(manifest);
    }
  }

  const snapshots = files.filter((file) => file.endsWith(".snap")).sort();
  for (const tsconfig of rootTsconfigs) configFiles.add(tsconfig);
  for (const tsconfig of files.filter(
    (file) => isTsconfigFile(file) && !isRootTsconfig(file),
  )) {
    const text = await readTextIfExists(path.join(repoRoot, tsconfig));
    if (text !== null && tsconfigHasJestTypes(text)) configFiles.add(tsconfig);
  }
  for (const lockfile of LOCKFILES)
    if (fileSet.has(lockfile)) meta.add(lockfile);
  const testsList = [...tests].sort();
  const nonTestImporter = await findNonTestImportersOfTests({
    repoRoot,
    files,
    tests: new Set(testsList),
    exempt: new Set([...setup, ...configFiles]),
  });
  if (nonTestImporter !== null) {
    throw new Refusal(
      "out-of-scope",
      `${nonTestImporter.importer} imports the test file ${nonTestImporter.test}; something other than Jest consumes the test files`,
    );
  }
  return {
    testCommand:
      options?.ciCoverage === true
        ? { ...parsedTestCommand, ciCoverage: true }
        : parsedTestCommand,
    editable: {
      tests: testsList,
      setup: [...setup].sort(),
      snapshots,
      config: [...configFiles].sort(),
      meta: [...meta].sort(),
    },
    jestProjects: planned.map((project) => project.migration),
    ...(options?.minCiNodeMajor === undefined
      ? {}
      : { minCiNodeMajor: options.minCiNodeMajor }),
    ...(options?.nodeBelowVitest5 === undefined
      ? {}
      : { nodeBelowVitest5: options.nodeBelowVitest5 }),
    ...configGapRows([config, ...planned.map((project) => project.config)]),
  };
}
