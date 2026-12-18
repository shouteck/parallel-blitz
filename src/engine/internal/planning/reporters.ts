import path from "node:path";
import type { TestCommand } from "../../../contracts/index.js";
import { Refusal } from "../../../contracts/index.js";
import { isRecord } from "./common.js";

const JEST_JUNIT_ALLOWED_KEYS = new Set([
  "outputDirectory",
  "outputName",
  "uniqueOutputName",
  "suiteName",
  "suiteNameTemplate",
  "classNameTemplate",
  "titleTemplate",
  "ancestorSeparator",
  "addFileAttribute",
  "includeConsoleOutput",
  "includeShortConsoleOutput",
  "reportTestSuiteErrors",
  "usePathForSuiteName",
  "noStackTrace",
]);

function unsupportedJestJunitConfig(detail: string): never {
  throw new Refusal(
    "unsupported-config",
    `unsupported jest-junit configuration: ${detail}`,
  );
}

function stripJunitRootDir(outputDirectory: string): string {
  if (outputDirectory === "<rootDir>") return "";
  return outputDirectory.startsWith("<rootDir>/")
    ? outputDirectory.slice("<rootDir>/".length)
    : outputDirectory;
}

interface JestReporterTranslation {
  readonly reporters?: readonly string[];
  readonly junitOutputFile?: string;
  readonly notices: readonly string[];
}

function jestJunitOutputFileFromBlock(
  block: unknown,
  testCommand: TestCommand,
): string {
  const junitEnvName = Object.keys(testCommand.env).find((name) =>
    name.startsWith("JEST_JUNIT_"),
  );
  if (junitEnvName !== undefined) {
    unsupportedJestJunitConfig(
      `test script environment variable ${junitEnvName} can change the output location`,
    );
  }
  if (block === undefined) return "junit.xml";
  if (!isRecord(block)) {
    unsupportedJestJunitConfig("package.json block must be an object");
  }
  for (const key of Object.keys(block)) {
    if (!JEST_JUNIT_ALLOWED_KEYS.has(key)) {
      unsupportedJestJunitConfig(`unsupported package.json key ${key}`);
    }
  }
  if (
    block.uniqueOutputName !== undefined &&
    block.uniqueOutputName !== false &&
    block.uniqueOutputName !== "false"
  ) {
    unsupportedJestJunitConfig(
      'uniqueOutputName must be absent, false, or "false"',
    );
  }
  const outputDirectoryValue = block.outputDirectory;
  if (
    outputDirectoryValue !== undefined &&
    typeof outputDirectoryValue !== "string"
  ) {
    unsupportedJestJunitConfig("outputDirectory must be a string");
  }
  const outputDirectory = stripJunitRootDir(
    outputDirectoryValue === undefined ? "." : outputDirectoryValue,
  );
  if (
    path.posix.isAbsolute(outputDirectory) ||
    outputDirectory.split("/").includes("..")
  ) {
    unsupportedJestJunitConfig(
      `outputDirectory must be repo-relative and contain no .. segment: ${outputDirectory}`,
    );
  }
  const outputNameValue = block.outputName;
  if (outputNameValue !== undefined && typeof outputNameValue !== "string") {
    unsupportedJestJunitConfig("outputName must be a string");
  }
  const outputName =
    outputNameValue === undefined ? "junit.xml" : outputNameValue;
  if (
    outputName === "" ||
    outputName === "." ||
    outputName === ".." ||
    outputName.includes("/")
  ) {
    unsupportedJestJunitConfig(
      "outputName must be a plain file name with no /",
    );
  }
  const outputFile = path.posix.normalize(
    path.posix.join(outputDirectory, outputName),
  );
  // The path is written unquoted into the migrated npm script.
  if (!/^[A-Za-z0-9._/-]+$/.test(outputFile)) {
    unsupportedJestJunitConfig(
      `output path must use only letters, digits, ".", "_", "-" and "/": ${outputFile}`,
    );
  }
  return outputFile;
}

function jestJunitOutputFile(
  packageJson: Record<string, unknown>,
  testCommand: TestCommand,
): string | undefined {
  if (!testCommand.jestArgs.includes("--reporters=jest-junit")) {
    return undefined;
  }
  return jestJunitOutputFileFromBlock(packageJson["jest-junit"], testCommand);
}

function reporterNameAndOptions(
  entry: unknown,
): { readonly name: string; readonly options?: unknown } | null {
  if (typeof entry === "string") return { name: entry };
  if (Array.isArray(entry) && typeof entry[0] === "string") {
    return { name: entry[0], options: entry[1] };
  }
  return null;
}

export function jestReporterMigration(
  packageJson: Record<string, unknown>,
  testCommand: TestCommand,
  configRaw: Readonly<Record<string, unknown>>,
): JestReporterTranslation {
  const hasConfigReporters = Object.prototype.hasOwnProperty.call(
    configRaw,
    "reporters",
  );
  const scriptHasReporters = testCommand.jestArgs.some((flag) =>
    flag.startsWith("--reporters="),
  );
  if (hasConfigReporters && scriptHasReporters) {
    unsupportedJestJunitConfig(
      'Jest config key "reporters" conflicts with script reporters',
    );
  }
  if (!hasConfigReporters) {
    const junitOutputFile = jestJunitOutputFile(packageJson, testCommand);
    return {
      ...(junitOutputFile === undefined ? {} : { junitOutputFile }),
      notices: [],
    };
  }

  const rawReporters = configRaw.reporters;
  const entries = Array.isArray(rawReporters) ? rawReporters : [rawReporters];
  const reporters: string[] = [];
  const notices: string[] = [];
  let junitOptions: unknown;
  let junitSeen = false;
  for (const entry of entries) {
    const parsed = reporterNameAndOptions(entry);
    if (parsed === null) {
      notices.push(
        `Jest reporter ${String(entry)} has no Vitest equivalent and was dropped.`,
      );
      continue;
    }
    if (parsed.name === "default") {
      reporters.push("default");
    } else if (parsed.name === "summary") {
      // Vitest's default reporter already prints the summary.
    } else if (parsed.name === "github-actions") {
      reporters.push("github-actions");
    } else if (parsed.name === "jest-junit") {
      reporters.push("junit");
      if (!junitSeen) {
        junitSeen = true;
        junitOptions =
          parsed.options === undefined
            ? packageJson["jest-junit"]
            : parsed.options;
      }
    } else {
      notices.push(
        `Jest reporter ${parsed.name} has no Vitest equivalent and was dropped.`,
      );
    }
  }
  const emitsReporters = !(
    reporters.length === 0 ||
    (reporters.length === 1 && reporters[0] === "default")
  );
  return {
    ...(emitsReporters ? { reporters } : {}),
    ...(junitSeen
      ? {
          junitOutputFile: jestJunitOutputFileFromBlock(
            junitOptions,
            testCommand,
          ),
        }
      : {}),
    notices,
  };
}
