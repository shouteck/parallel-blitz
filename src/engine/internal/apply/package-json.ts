import { readFileSync } from "node:fs";
import path from "node:path";
import { Refusal } from "../../../contracts/index.js";
import type {
  JestCoexistMigration,
  TestCommand,
} from "../../../contracts/index.js";
import { detectIndent } from "../fs-utils.js";
import { setDependencyInOrder } from "../dependency-order.js";
import {
  rangeLowestVersion,
  resolveCatalogRange,
  VITEST_MOCK_EXTENDED_V3_VERSION,
  VITEST_MOCK_EXTENDED_V4_VERSION,
  VITEST_NODE18_VERSION,
  vitestRangeMajor,
  workspaceVitestRange,
} from "../package-catalog.js";
import {
  isJestClearCacheScript,
  parseTestScript,
  sameTestCommandHead,
  testScriptInvokesJest,
} from "../plan.js";
import {
  isRecord,
  normalizeEnvironment,
  VITE_PEER_VERSION,
  VITEST_V4_VERSION,
  VITEST_VERSION,
} from "./common.js";

const JSDOM_VERSION = "26.1.0";

function dependencyRangePrefix(packageJson: Record<string, unknown>): string {
  let caret = 0;
  let tilde = 0;
  let exact = 0;
  for (const key of ["dependencies", "devDependencies"]) {
    const dependencies = packageJson[key];
    if (
      typeof dependencies !== "object" ||
      dependencies === null ||
      Array.isArray(dependencies)
    ) {
      continue;
    }
    for (const value of Object.values(dependencies)) {
      if (typeof value !== "string") continue;
      const match = /^(\^|~)?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.exec(value);
      if (match === null) continue;
      if (match[1] === "^") caret += 1;
      else if (match[1] === "~") tilde += 1;
      else exact += 1;
    }
  }
  const total = caret + tilde + exact;
  if (caret > total / 2) return "^";
  if (tilde > total / 2) return "~";
  return "";
}

function shellQuoteEnv(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function migratedVitestCommand(
  originalScript: string,
  testCommand: TestCommand,
): string {
  const envEntries = Object.entries(testCommand.env);
  const envText = envEntries
    .map(([key, value]) => `${key}=${shellQuoteEnv(value)}`)
    .join(" ");
  const usesCrossEnv = /^\s*cross-env(?:\s|$)/.test(originalScript);
  const prefix =
    envEntries.length === 0
      ? ""
      : usesCrossEnv
        ? `cross-env ${envText} `
        : `${envText} `;
  const args: string[] = [];
  if (testCommand.coverage) args.push("--coverage");
  for (const flag of testCommand.jestArgs) {
    if (flag === "--runInBand") {
      continue;
    }
    if (flag === "--reporters=default") {
      args.push("--reporter=default");
      continue;
    }
    if (flag === "--reporters=jest-junit") {
      args.push(
        "--reporter=junit",
        `--outputFile.junit=${testCommand.junitOutputFile ?? "junit.xml"}`,
      );
      continue;
    }
    const timeout = /^--testTimeout=(\d+)$/.exec(flag);
    if (timeout !== null) {
      const value = timeout[1] ?? "0";
      args.push(`--testTimeout=${value}`, `--hookTimeout=${value}`);
    } else {
      args.push(flag);
    }
  }
  const command = testCommand.watch === true ? "vitest --watch" : "vitest run";
  return `${prefix}${command}${args.length > 0 ? ` ${args.join(" ")}` : ""}`;
}

function migratedTestScript(
  originalScript: string,
  testCommand: TestCommand,
): string {
  const scriptHead =
    testCommand.scriptHead === undefined ? "" : `${testCommand.scriptHead} && `;
  const command = `${scriptHead}${migratedVitestCommand(originalScript, testCommand)}`;
  return testCommand.scriptTail === undefined
    ? command
    : `${command} && ${testCommand.scriptTail}`;
}

function rewriteScriptConfigPathArgument(
  script: string,
  jestConfigPath: string,
  vitestConfigPath: string,
): string {
  const targets = new Set([jestConfigPath, `./${jestConfigPath}`]);
  let out = "";
  let index = 0;
  while (index < script.length) {
    const char = script.charAt(index);
    if (/\s/.test(char)) {
      out += char;
      index += 1;
      continue;
    }
    if (/[&|;()<>]/.test(char)) {
      out += char;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      const quoteChar = char;
      let end = index + 1;
      while (end < script.length) {
        if (quoteChar === '"' && script[end] === "\\") end += 1;
        else if (script[end] === quoteChar) break;
        end += 1;
      }
      if (end >= script.length) {
        out += script.slice(index);
        break;
      }
      const inner = script.slice(index + 1, end);
      out +=
        quoteChar + (targets.has(inner) ? vitestConfigPath : inner) + quoteChar;
      index = end + 1;
      continue;
    }
    let end = index;
    while (end < script.length && !/[\s&|;()<>]/.test(script.charAt(end))) {
      end += 1;
    }
    const word = script.slice(index, end);
    out += targets.has(word) ? vitestConfigPath : word;
    index = end;
  }
  return out;
}

export interface MigrationVitestRange {
  /** The `vitest` range the migration writes to package.json. */
  readonly range: string;
  /** The workspace or catalog range the migration follows, or null. */
  readonly workspaceRange: string | null;
  /** The range the engine installs when it does not follow the workspace. */
  readonly engineRange: string;
  /** `range` with a `catalog:` reference resolved where the catalog has it. */
  readonly resolvedRange: string;
  /** Major of `resolvedRange`, or null when it cannot be parsed. */
  readonly major: number | null;
  /** The engine installs Vitest 5 itself, so `vite` must be present as its peer. */
  readonly needsVitePeer: boolean;
}

/** The facts the selection reads from the plan. */
export interface MigrationNodeFacts {
  readonly minCiNodeMajor?: number;
  readonly nodeBelowVitest5?: string;
  readonly keptTypesNodeVersion?: string;
}

const VITEST5_LOWEST_VITE: readonly [number, number, number] = [6, 4, 0];
const VITEST5_LOWEST_TYPES_NODE_MAJOR = 22;

function manifestDependencyRange(
  repoRoot: string,
  manifest: Record<string, unknown>,
  name: string,
): string | null {
  for (const field of ["dependencies", "devDependencies"]) {
    const dependencies = manifest[field];
    if (!isRecord(dependencies)) continue;
    const range = dependencies[name];
    if (typeof range === "string") {
      return resolveCatalogRange(repoRoot, name, range);
    }
  }
  return null;
}

function readManifest(repoRoot: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(path.join(repoRoot, "package.json"), "utf8"),
    );
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Vitest 5 needs Node ^22.12 || >=24, a `vite` peer ^6.4 || ^7 || ^8, and an
// optional `@types/node` peer ^22 || >=24 (npm refuses the install outside it).
function projectTakesVitest5(
  repoRoot: string | undefined,
  node: MigrationNodeFacts,
): boolean {
  if (node.nodeBelowVitest5 !== undefined) return false;
  if (repoRoot === undefined) return true;
  const manifest = readManifest(repoRoot);
  const vite = manifestDependencyRange(repoRoot, manifest, "vite");
  const viteLowest = vite === null ? null : rangeLowestVersion(vite);
  if (viteLowest !== null && belowLowestVite(viteLowest)) return false;
  // An undeclared @types/node that Jest provided is declared at its installed
  // version once Jest leaves, so it counts like a declared one.
  const typesNode =
    manifestDependencyRange(repoRoot, manifest, "@types/node") ??
    node.keptTypesNodeVersion ??
    null;
  const typesNodeLowest =
    typesNode === null ? null : rangeLowestVersion(typesNode);
  return !(
    typesNodeLowest !== null &&
    typesNodeLowest[0] < VITEST5_LOWEST_TYPES_NODE_MAJOR
  );
}

function belowLowestVite(version: readonly [number, number, number]): boolean {
  const [major, minor, patch] = version;
  const [floorMajor, floorMinor, floorPatch] = VITEST5_LOWEST_VITE;
  return (major - floorMajor || minor - floorMinor || patch - floorPatch) < 0;
}

/**
 * The single source for the Vitest range this migration installs: the
 * workspace or catalog range first, Vitest 3.1.4 for Node 18 CI, then
 * VITEST_VERSION (Vitest 5) unless a Node version below 22.12, a `vite` below
 * 6.4 or an `@types/node` below 22 holds the project on VITEST_V4_VERSION.
 * `rangePrefix` is the package's range style (`^`, `~` or none) and
 * `followWorkspace` false skips the workspace lookup.
 */
export function migrationVitestRange(
  repoRoot: string | undefined,
  node: MigrationNodeFacts,
  rangePrefix = "",
  followWorkspace = true,
): MigrationVitestRange {
  const minCiNodeMajor = node.minCiNodeMajor;
  const workspaceRange =
    followWorkspace && repoRoot !== undefined
      ? workspaceVitestRange(repoRoot)
      : null;
  const vitest5 = minCiNodeMajor !== 18 && projectTakesVitest5(repoRoot, node);
  const engineRange =
    minCiNodeMajor === 18
      ? `~${VITEST_NODE18_VERSION}`
      : `${rangePrefix}${vitest5 ? VITEST_VERSION : VITEST_V4_VERSION}`;
  const range =
    minCiNodeMajor === 18 ? engineRange : (workspaceRange ?? engineRange);
  const resolvedRange =
    range === "catalog:" && repoRoot !== undefined
      ? resolveCatalogRange(repoRoot, "vitest", range)
      : range;
  return {
    range,
    workspaceRange,
    engineRange,
    resolvedRange,
    major: vitestRangeMajor(resolvedRange),
    needsVitePeer: vitest5 && range === engineRange,
  };
}

export function rewritePackageJson(
  packageText: string,
  environment: string,
  testCommand: TestCommand,
  coverageProvider: "v8" | "istanbul" | null,
  jestOnlyPackagesToRemove: ReadonlySet<string>,
  deletedJestConfigPath: string | null = null,
  generatedVitestConfigPath = "vitest.config.mjs",
  installDependencies = true,
  repoRoot?: string,
  minCiNodeMajor?: number,
  notice?: (message: string) => void,
  keepTypesJest = false,
  coexist?: JestCoexistMigration,
  selection: Pick<
    MigrationNodeFacts,
    "nodeBelowVitest5" | "keptTypesNodeVersion"
  > = {},
): string {
  const indent = detectIndent(packageText);
  const trailingNewline = packageText.endsWith("\n");
  const packageJson = JSON.parse(packageText) as Record<string, unknown>;
  const rangePrefix = dependencyRangePrefix(packageJson);
  const engineVersion = (version: string): string => `${rangePrefix}${version}`;
  const vitest = migrationVitestRange(
    repoRoot,
    {
      ...(minCiNodeMajor === undefined ? {} : { minCiNodeMajor }),
      ...(selection.nodeBelowVitest5 === undefined
        ? {}
        : { nodeBelowVitest5: selection.nodeBelowVitest5 }),
      ...(selection.keptTypesNodeVersion === undefined
        ? {}
        : { keptTypesNodeVersion: selection.keptTypesNodeVersion }),
    },
    rangePrefix,
    installDependencies,
  );
  const workspaceVitest = vitest.workspaceRange;
  const node18 = minCiNodeMajor === 18;
  const vitestDependencyRange = vitest.range;
  if (node18) {
    if (workspaceVitest !== null) {
      const resolved =
        workspaceVitest === "catalog:" && repoRoot !== undefined
          ? resolveCatalogRange(repoRoot, "vitest", "catalog:")
          : workspaceVitest;
      const major = Number(/^(?:\D*)(\d+)/.exec(resolved)?.[1] ?? NaN);
      if (major >= 4) {
        throw new Refusal(
          "unsupported-config",
          "workspace Vitest 4 range cannot satisfy Node 18 CI",
        );
      }
    }
  }
  if (coexist === undefined) {
    delete packageJson.jest;
  }

  const scripts =
    typeof packageJson.scripts === "object" && packageJson.scripts !== null
      ? (packageJson.scripts as Record<string, unknown>)
      : undefined;
  let migratedScriptAlreadyVitest = false;
  if (scripts !== undefined && coexist !== undefined) {
    const migratedScriptName = testCommand.script ?? "test";
    const originalMigratedScript = scripts[migratedScriptName];
    if (typeof originalMigratedScript !== "string") {
      throw new Refusal(
        "unsupported-test-script",
        `package.json script "${migratedScriptName}" is missing`,
      );
    }
    migratedScriptAlreadyVitest = originalMigratedScript
      .trimStart()
      .startsWith("vitest");
    const existingTestJest = scripts["test:jest"];
    if (typeof existingTestJest === "string" && !migratedScriptAlreadyVitest) {
      throw new Refusal(
        "unsupported-test-script",
        'package.json script "test:jest" already exists',
      );
    }
    const jestFallback =
      typeof existingTestJest === "string"
        ? existingTestJest
        : originalMigratedScript;
    const rewrittenScripts: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(scripts)) {
      if (name === migratedScriptName) {
        rewrittenScripts[name] = migratedScriptAlreadyVitest
          ? originalMigratedScript
          : migratedTestScript(originalMigratedScript, testCommand);
        rewrittenScripts["test:jest"] = jestFallback;
      } else if (name !== "test:jest") {
        rewrittenScripts[name] = value;
      }
    }
    packageJson.scripts = rewrittenScripts;
  }
  if (scripts !== undefined && coexist === undefined) {
    const migratedScriptName = testCommand.script ?? "test";
    const originalMigratedScript =
      typeof scripts[migratedScriptName] === "string"
        ? scripts[migratedScriptName]
        : "";
    const migratedHead = migratedVitestCommand(
      originalMigratedScript,
      testCommand,
    );
    migratedScriptAlreadyVitest = originalMigratedScript
      .trimStart()
      .startsWith("vitest");
    if (!migratedScriptAlreadyVitest) {
      scripts[migratedScriptName] = migratedTestScript(
        originalMigratedScript,
        testCommand,
      );
    }
    for (const [name, value] of Object.entries(scripts)) {
      if (
        name === "test" ||
        name === testCommand.script ||
        typeof value !== "string"
      ) {
        continue;
      }
      if (isJestClearCacheScript(value)) {
        Reflect.deleteProperty(scripts, name);
        notice?.(
          `Script "${name}" (jest --clearCache) was removed: Vitest keeps no Jest cache to clear.`,
        );
        continue;
      }
      if (value.trim() === "jest --coverage") {
        scripts[name] = "vitest run --coverage";
        continue;
      }
      if (
        value.trim() === "jest --updateSnapshot" ||
        value.trim() === "jest -u"
      ) {
        scripts[name] = "vitest run --update";
        continue;
      }
      const debugTokens = value.trim().split(/\s+/);
      const debugFlags = debugTokens.slice(3);
      const runInBandCount = debugFlags.filter(
        (flag) => flag === "--runInBand" || flag === "-i",
      ).length;
      const watchCount = debugFlags.filter(
        (flag) => flag === "--watch" || flag === "--watchAll",
      ).length;
      if (
        debugTokens[0] === "node" &&
        debugTokens[1] === "--inspect-brk" &&
        [
          "./node_modules/jest/bin/jest.js",
          "node_modules/jest/bin/jest.js",
          "./node_modules/.bin/jest",
          "node_modules/.bin/jest",
        ].includes(debugTokens[2] ?? "") &&
        runInBandCount <= 1 &&
        watchCount <= 1 &&
        debugFlags.length === runInBandCount + watchCount
      ) {
        scripts[name] =
          `${watchCount === 0 ? "vitest run" : "vitest"} --inspect-brk --no-file-parallelism`;
        continue;
      }
      if (/^jest\s+--(?:watch|watchAll)$/.test(value.trim())) {
        scripts[name] = "vitest";
        continue;
      }
      let siblingCommand: TestCommand | null = null;
      if (testScriptInvokesJest(value)) {
        try {
          siblingCommand = parseTestScript(value);
        } catch {
          siblingCommand = null;
        }
      }
      if (siblingCommand !== null) {
        if (
          siblingCommand.scriptTail === undefined &&
          sameTestCommandHead(siblingCommand, testCommand)
        ) {
          scripts[name] = migratedHead;
          continue;
        }
        throw new Refusal(
          "unsupported-test-script",
          `package.json script "${name}" runs Jest with a different test command`,
        );
      }
      if (value.trim() === "jest") {
        scripts[name] = "vitest run";
      }
    }
    if (deletedJestConfigPath !== null) {
      for (const [name, value] of Object.entries(scripts)) {
        if (typeof value !== "string") continue;
        scripts[name] = rewriteScriptConfigPathArgument(
          value,
          deletedJestConfigPath,
          generatedVitestConfigPath,
        );
      }
    }
  }

  const productionDependencies =
    typeof packageJson.dependencies === "object" &&
    packageJson.dependencies !== null &&
    !Array.isArray(packageJson.dependencies)
      ? (packageJson.dependencies as Record<string, unknown>)
      : undefined;
  const vitestInDependencies =
    productionDependencies !== undefined &&
    (productionDependencies.jest !== undefined ||
      productionDependencies["@types/jest"] !== undefined ||
      (migratedScriptAlreadyVitest &&
        productionDependencies.vitest !== undefined));

  const pruneLegacyJestDomTypes = ["dependencies", "devDependencies"].some(
    (key) => {
      const deps = packageJson[key];
      if (typeof deps !== "object" || deps === null || Array.isArray(deps)) {
        return false;
      }
      const spec = (deps as Record<string, unknown>)[
        "@testing-library/jest-dom"
      ];
      const match = typeof spec === "string" ? spec.match(/(\d+)/) : null;
      return match !== null && Number(match[1]) >= 6;
    },
  );
  if (coexist === undefined) {
    for (const key of ["dependencies", "devDependencies"]) {
      const dependencies = packageJson[key];
      if (
        typeof dependencies !== "object" ||
        dependencies === null ||
        Array.isArray(dependencies)
      ) {
        continue;
      }
      const record = dependencies as Record<string, unknown>;
      delete record.jest;
      delete record["ts-jest"];
      delete record["babel-jest"];
      if (!keepTypesJest) {
        delete record["@types/jest"];
      }
      if (pruneLegacyJestDomTypes) {
        delete record["@types/testing-library__jest-dom"];
      }
      for (const packageName of jestOnlyPackagesToRemove) {
        Reflect.deleteProperty(record, packageName);
      }
    }

    let mockExtendedSection: Record<string, unknown> | undefined;
    for (const key of ["dependencies", "devDependencies"]) {
      const dependencies = packageJson[key];
      if (!isRecord(dependencies)) continue;
      if (
        Object.prototype.hasOwnProperty.call(
          dependencies,
          "jest-mock-extended",
        ) &&
        mockExtendedSection === undefined
      ) {
        mockExtendedSection = dependencies;
      }
      delete dependencies["jest-mock-extended"];
    }
    if (mockExtendedSection !== undefined) {
      const vitestMajor = Number(
        /^(?:\D*)(\d+)/.exec(vitest.resolvedRange)?.[1] ?? NaN,
      );
      setDependencyInOrder(
        mockExtendedSection,
        "vitest-mock-extended",
        engineVersion(
          vitestMajor === 3
            ? VITEST_MOCK_EXTENDED_V3_VERSION
            : VITEST_MOCK_EXTENDED_V4_VERSION,
        ),
      );
    }
  }

  if (installDependencies && vitestInDependencies) {
    setDependencyInOrder(
      productionDependencies,
      "vitest",
      vitestDependencyRange,
    );
  }

  const addVitePeer =
    installDependencies &&
    vitest.needsVitePeer &&
    productionDependencies?.vite === undefined &&
    (!isRecord(packageJson.devDependencies) ||
      packageJson.devDependencies.vite === undefined);
  if (
    installDependencies &&
    packageJson.devDependencies === undefined &&
    (!vitestInDependencies ||
      coverageProvider !== null ||
      normalizeEnvironment(environment) === "jsdom" ||
      addVitePeer)
  ) {
    packageJson.devDependencies = {};
  }
  const devDependencies =
    typeof packageJson.devDependencies === "object" &&
    packageJson.devDependencies !== null
      ? (packageJson.devDependencies as Record<string, unknown>)
      : undefined;
  if (installDependencies && devDependencies !== undefined) {
    if (vitestInDependencies) {
      if (coexist === undefined) {
        delete devDependencies.vitest;
      }
    } else {
      setDependencyInOrder(devDependencies, "vitest", vitestDependencyRange);
    }
    if (addVitePeer) {
      // Vitest 5 takes vite as a required peer instead of a dependency.
      setDependencyInOrder(
        devDependencies,
        "vite",
        engineVersion(VITE_PEER_VERSION),
      );
    }
    if (coverageProvider !== null) {
      const coverageDependency = `@vitest/coverage-${coverageProvider}`;
      const hasAnotherCoverageProvider =
        migratedScriptAlreadyVitest &&
        Object.keys(devDependencies).some(
          (name) =>
            name.startsWith("@vitest/coverage-") && name !== coverageDependency,
        );
      if (!hasAnotherCoverageProvider) {
        let coverageRange = vitestDependencyRange;
        if (workspaceVitest === "catalog:" && !node18) {
          coverageRange =
            repoRoot !== undefined &&
            resolveCatalogRange(repoRoot, coverageDependency, "catalog:") !==
              "catalog:"
              ? "catalog:"
              : vitest.engineRange;
        }
        setDependencyInOrder(
          devDependencies,
          coverageDependency,
          coverageRange,
        );
      }
    }
    if (
      coexist === undefined &&
      normalizeEnvironment(environment) === "jsdom" &&
      devDependencies.jsdom === undefined &&
      devDependencies["happy-dom"] === undefined
    ) {
      setDependencyInOrder(
        devDependencies,
        "jsdom",
        engineVersion(JSDOM_VERSION),
      );
    }
    if (node18) {
      const declaredVite = devDependencies.vite ?? productionDependencies?.vite;
      if (
        typeof declaredVite === "string" &&
        /(?:^|[\s|])(?:\^|~|>=)?7(?:\.|\s|$)/.test(declaredVite)
      ) {
        notice?.(
          "existing vite dependency range allows Vite 7, which does not support Node 18",
        );
      }
    }
  }

  return (
    JSON.stringify(packageJson, null, indent) + (trailingNewline ? "\n" : "")
  );
}
