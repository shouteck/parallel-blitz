import type { Plan } from "../../../contracts/index.js";
import { coverageMigration } from "../coverage-settings.js";
import { jestMajorVersion, type JestConfigInfo } from "../jest-config.js";
import { JEST_FN_GLOBAL_FILE } from "../jest-fn-global.js";
import { TESTING_LIBRARY_TIMERS_FILE } from "../testing-library-timers.js";
import { JEST_GLOBALS_FILE } from "../jest-globals.js";
import { VITEST_GLOBAL_SETUP_FILE } from "../jest-global-setup.js";
import {
  mapperAliasEntries,
  moduleNameMapperRegexLiteral,
  plainAliases,
  stripRootDir,
  type AliasTarget,
  type MapperAliasEntry,
} from "../module-name-mapper.js";
import { translateTestSelection } from "../test-selection.js";
import { normalizeEnvironment, quote } from "./common.js";

function includePatterns(config: JestConfigInfo): string[] {
  const hasSelectionSetting =
    config.testMatch.length > 0 ||
    config.testRegex.length > 0 ||
    config.roots.length > 0 ||
    Object.prototype.hasOwnProperty.call(config.raw, "rootDir") ||
    Object.prototype.hasOwnProperty.call(
      config.raw,
      "testPathIgnorePatterns",
    ) ||
    config.modulePathIgnorePatterns.length > 0 ||
    config.moduleFileExtensions.length > 0;
  if (!hasSelectionSetting) {
    return ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "**/__tests__/**/*.[jt]s?(x)"];
  }
  return translateTestSelection(config).include;
}

export function generateVitestConfig(
  config: JestConfigInfo,
  plan: Plan,
  coverage: ReturnType<typeof coverageMigration>,
  hasImplicitMocks: boolean,
  hasTestingLibraryTimers: boolean,
  hasJestFnGlobal: boolean,
  hasJestGlobals: boolean,
  hasGlobalSetup: boolean,
  directoryAliases: Readonly<Record<string, AliasTarget>>,
  explicitGlobals: boolean,
  vitestMajor: number | null = null,
  eachTitles = false,
): string {
  const mapperAliases = plainAliases(config.moduleNameMapper);
  const orderedMapperAliases = mapperAliasEntries(config.moduleNameMapper);
  const useArrayAliases = orderedMapperAliases.some(
    (entry) => entry.newlySupportedRegex,
  );
  const sortedDirectoryAliases = Object.entries(directoryAliases).sort(
    ([left], [right]) => (left < right ? -1 : left > right ? 1 : 0),
  );
  const aliasEntries = [
    ...Object.entries(mapperAliases),
    ...sortedDirectoryAliases,
  ];
  const arrayAliasEntries: MapperAliasEntry[] = [
    ...orderedMapperAliases,
    ...sortedDirectoryAliases.map(([find, alias]) => ({
      find,
      value: alias.value,
      kind: alias.kind,
      newlySupportedRegex: false,
      origin: "plain" as const,
      rawKey: find,
      rawValue: alias.value,
    })),
  ];
  const setupFiles = [
    ...(hasJestGlobals ? [JEST_GLOBALS_FILE] : []),
    ...(hasImplicitMocks ? ["vitest.mocks.mjs"] : []),
    ...(hasTestingLibraryTimers ? [TESTING_LIBRARY_TIMERS_FILE] : []),
    ...(hasJestFnGlobal ? [JEST_FN_GLOBAL_FILE] : []),
    ...[...config.setupFiles, ...config.setupFilesAfterEnv].map(stripRootDir),
  ];
  const includes = includePatterns(config);
  const selection = translateTestSelection(config);
  const lines: string[] = [];
  const hasAliases = useArrayAliases
    ? arrayAliasEntries.length > 0
    : aliasEntries.length > 0;
  const hasPathAliases = useArrayAliases
    ? arrayAliasEntries.some(
        (entry) =>
          entry.kind === "path" ||
          (entry.kind === "regex" && entry.value.startsWith("<rootDir>/")),
      )
    : aliasEntries.some(([, alias]) => alias.kind === "path");

  for (const gap of config.gaps) {
    lines.push(
      `// TODO(parallel-blitz): ${gap.setting} from the Jest config was left out: ${gap.reason.replaceAll("\n", " ")}.`,
    );
  }
  if (config.gaps.length > 0) lines.push("");
  if (hasPathAliases) {
    lines.push('import path from "node:path";');
  }
  const writesCoverageExclude =
    coverage !== null && coverage.detailed && coverage.exclude.length > 0;
  const vitestConfigImports = [
    ...(selection.writesExclude ? ["configDefaults"] : []),
    ...(writesCoverageExclude ? ["coverageConfigDefaults"] : []),
    "defineConfig",
  ];
  lines.push(
    `import { ${vitestConfigImports.join(", ")} } from "vitest/config";`,
  );
  lines.push("");
  if (config.collectCoverageWhen?.declaration != null) {
    lines.push(config.collectCoverageWhen.declaration);
    lines.push("");
  }
  lines.push("export default defineConfig({");
  if (hasAliases) {
    lines.push("  resolve: {");
    if (useArrayAliases) {
      lines.push("    alias: [");
      for (const entry of arrayAliasEntries) {
        const find =
          entry.kind === "regex"
            ? moduleNameMapperRegexLiteral(entry.find, entry.value)
            : quote(entry.find);
        let replacement: string;
        if (entry.kind === "path") {
          replacement = `path.resolve(import.meta.dirname, ${quote(entry.value)})`;
        } else if (entry.kind === "module") {
          replacement = quote(entry.value);
        } else if (entry.value.startsWith("<rootDir>/")) {
          const rootRelative = entry.value.slice("<rootDir>/".length);
          replacement = `path.resolve(import.meta.dirname, ${quote(rootRelative)})`;
        } else {
          replacement = quote(entry.value);
        }
        lines.push(`      { find: ${find}, replacement: ${replacement} },`);
      }
      lines.push("    ],");
    } else {
      lines.push("    alias: {");
      for (const [key, alias] of aliasEntries) {
        const target =
          alias.kind === "path"
            ? `path.resolve(import.meta.dirname, ${quote(alias.value)})`
            : quote(alias.value);
        lines.push(`      ${quote(key)}: ${target},`);
      }
      lines.push("    },");
    }
    lines.push("  },");
  }
  lines.push("  test: {");
  lines.push(
    `    environment: ${quote(normalizeEnvironment(config.environment))},`,
  );
  // Jest 29 changed the snapshot format defaults, and Vitest uses the new ones;
  // snapshots written by Jest 27 or 28 keep matching with the old ones.
  const jestMajor = jestMajorVersion(config.jestVersion);
  if (jestMajor !== null && jestMajor < 29) {
    lines.push(
      "    snapshotFormat: { escapeString: true, printBasicPrototype: true },",
    );
  }
  if (plan.vitestReporters !== undefined) {
    lines.push("    reporters: [");
    for (const reporter of plan.vitestReporters) {
      lines.push(`      ${quote(reporter)},`);
    }
    lines.push("    ],");
    if (
      plan.vitestReporters.includes("junit") &&
      typeof plan.testCommand.junitOutputFile === "string"
    ) {
      lines.push("    outputFile: {");
      lines.push(`      junit: ${quote(plan.testCommand.junitOutputFile)},`);
      lines.push("    },");
    }
  }
  if (!explicitGlobals) {
    lines.push("    globals: true,");
  }
  const environmentOptions = config.raw.testEnvironmentOptions;
  const customUrl =
    typeof environmentOptions === "object" &&
    environmentOptions !== null &&
    !Array.isArray(environmentOptions) &&
    typeof (environmentOptions as Record<string, unknown>).url === "string"
      ? ((environmentOptions as Record<string, unknown>).url as string)
      : "http://localhost/";
  if (normalizeEnvironment(config.environment) === "jsdom") {
    lines.push("    environmentOptions: {");
    lines.push("      jsdom: {");
    lines.push(`        url: ${quote(customUrl)},`);
    lines.push("      },");
    lines.push("    },");
  }
  const testTimeout = config.raw.testTimeout;
  if (
    typeof testTimeout === "number" &&
    Number.isFinite(testTimeout) &&
    testTimeout > 0
  ) {
    lines.push(`    testTimeout: ${String(testTimeout)},`);
    lines.push(`    hookTimeout: ${String(testTimeout)},`);
  }
  if (config.raw.clearMocks === true) {
    lines.push("    clearMocks: true,");
  } else if (vitestMajor !== null && vitestMajor >= 5) {
    // Vitest 5 clears mocks before every test by default; Jest does not.
    lines.push("    clearMocks: false,");
  }
  if (eachTitles && vitestMajor !== null && vitestMajor >= 5) {
    // Jest interpolates .each title values in full; Vitest 5 cuts them at 40.
    lines.push("    taskTitleValueFormatTruncate: 0,");
  }
  if (config.raw.resetMocks === true) {
    lines.push("    mockReset: true,");
  }
  if (config.raw.restoreMocks === true) {
    lines.push("    restoreMocks: true,");
  }
  const runInBand = plan.testCommand.jestArgs.includes("--runInBand");
  const cliMaxWorkers = plan.testCommand.jestArgs.some((flag) =>
    flag.startsWith("--maxWorkers="),
  );
  const maxWorkers = config.raw.maxWorkers;
  if (maxWorkers === 1 || maxWorkers === "1") {
    lines.push("    fileParallelism: false,");
  } else if (
    typeof maxWorkers === "number" &&
    Number.isFinite(maxWorkers) &&
    maxWorkers > 1
  ) {
    lines.push(`    maxWorkers: ${String(maxWorkers)},`);
  } else if (runInBand && !cliMaxWorkers && maxWorkers === undefined) {
    lines.push(
      "    // Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.",
    );
  }
  if (coverage !== null) {
    lines.push("    coverage: {");
    if (vitestMajor === 3 && config.raw.collectCoverageFrom === undefined) {
      lines.push("      all: false,");
    }
    if (coverage.enabled === true) {
      lines.push("      enabled: true,");
    } else if (typeof coverage.enabled === "object") {
      lines.push(`      enabled: ${coverage.enabled.expression},`);
    }
    lines.push(`      provider: ${quote(coverage.provider)},`);
    if (coverage.detailed) {
      lines.push(
        `      reportsDirectory: ${quote(coverage.reportsDirectory)},`,
      );
    }
    if (coverage.detailed || coverage.reporter.length > 0) {
      lines.push("      reporter: [");
      for (const reporter of coverage.reporter) {
        lines.push(`        ${quote(reporter)},`);
      }
      lines.push("      ],");
    }
    if (coverage.detailed) {
      if (coverage.include.length > 0) {
        lines.push("      include: [");
        for (const include of coverage.include) {
          lines.push(`        ${quote(include)},`);
        }
        lines.push("      ],");
      }
      if (coverage.exclude.length > 0) {
        lines.push("      exclude: [");
        lines.push("        ...coverageConfigDefaults.exclude,");
        for (const exclude of coverage.exclude) {
          lines.push(`        ${quote(exclude)},`);
        }
        lines.push("      ],");
      }
      if (coverage.thresholds !== null) {
        lines.push("      thresholds: {");
        for (const [key, value] of Object.entries(
          coverage.thresholds.global ?? {},
        )) {
          lines.push(`        ${key}: ${String(value)},`);
        }
        for (const [file, metrics] of Object.entries(
          coverage.thresholds.files,
        )) {
          const body = Object.entries(metrics)
            .map(([key, value]) => `${key}: ${String(value)}`)
            .join(", ");
          lines.push(`        ${quote(file)}: { ${body} },`);
        }
        lines.push("      },");
      }
    }
    lines.push("    },");
  }
  lines.push("    include: [");
  for (const include of includes) {
    lines.push(`      ${quote(include)},`);
  }
  lines.push("    ],");
  if (selection.writesExclude) {
    lines.push("    exclude: [");
    lines.push("      ...configDefaults.exclude,");
    for (const exclude of selection.exclude) {
      lines.push(`      ${quote(exclude)},`);
    }
    lines.push("    ],");
  }
  if (setupFiles.length > 0) {
    lines.push("    setupFiles: [");
    for (const setupFile of setupFiles) {
      lines.push(`      ${quote(setupFile)},`);
    }
    lines.push("    ],");
  }
  if (hasGlobalSetup) {
    lines.push(`    globalSetup: [${quote(VITEST_GLOBAL_SETUP_FILE)}],`);
  }
  lines.push("  },");
  lines.push("});");
  lines.push("");
  return lines.join("\n");
}
