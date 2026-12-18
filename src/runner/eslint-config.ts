import { readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import type { Exec, Plan, RunEnv } from "../contracts/index.js";
import { Refusal } from "../contracts/index.js";
import {
  addVitestConfigIgnoreToEslintFlatConfig,
  eslintConfigNeedsVitestConfigIgnore,
  eslintConfigReferencesJestPlugin,
  migrateEslintJestFlatConfig,
  setDependencyInOrder,
  VITEST_ESLINT_PLUGIN_VERSION,
} from "../engine/index.js";

import { insideRepo } from "./paths.js";
import { formatWithInstalledPrettier, hasPrettierConfig } from "./style.js";

const FLAT_CONFIG_FILES = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
];
const LEGACY_CONFIG_PATTERN = /^\.eslintrc(?:\.|$)/;
const JEST_PLUGIN_PACKAGE = "eslint-plugin-jest";
const JEST_PLUGIN_PREFIX = "plugin:jest/";
const PRESET_NAMES = ["flat/recommended", "flat/style", "flat/all"];

export const LINT_CONFIG_OPT_IN_NOTICE =
  "eslint-plugin-jest rules do not recognize tests that import from vitest; they were left as they are because lint config changes are off.";
export const LINT_CONFIG_VITEST_IGNORE_NOTICE =
  "eslint flat config uses projectService: true without ignoring vitest.config.mjs; vitest.config.mjs was not added to ignores because lint config changes are off.";

export interface EslintConfigScan {
  readonly flatFile: string | null;
  readonly flatReferencesJestPlugin: boolean;
  readonly flatNeedsVitestConfigIgnore: boolean;
  readonly legacyReferences: readonly string[];
}

export interface EslintConfigMutationPlan {
  readonly file: string | null;
  readonly metaFiles: readonly string[];
  readonly notices: readonly string[];
}

type JsonObject = Record<string, unknown>;

type EngineMigrationResult = NonNullable<
  ReturnType<typeof migrateEslintJestFlatConfig>
>;

export interface LintConfigMigration extends EngineMigrationResult {
  readonly file: string;
  readonly notice: string;
}

function asJsonObject(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function referencesJestPluginText(text: string): boolean {
  return (
    text.includes(JEST_PLUGIN_PACKAGE) || text.includes(JEST_PLUGIN_PREFIX)
  );
}

export async function scanEslintConfigs(
  repoRoot: string,
): Promise<EslintConfigScan> {
  for (const file of FLAT_CONFIG_FILES) {
    let source: string;
    try {
      source = await readFile(path.join(repoRoot, file), "utf8");
    } catch {
      continue;
    }
    return {
      flatFile: file,
      flatReferencesJestPlugin: eslintConfigReferencesJestPlugin(source),
      flatNeedsVitestConfigIgnore: eslintConfigNeedsVitestConfigIgnore(source),
      legacyReferences: [],
    };
  }

  const entries = await readdir(repoRoot, { withFileTypes: true }).catch(
    () => [],
  );
  const legacyReferences: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !LEGACY_CONFIG_PATTERN.test(entry.name)) continue;
    const text = await readFile(path.join(repoRoot, entry.name), "utf8").catch(
      () => "",
    );
    if (referencesJestPluginText(text)) legacyReferences.push(entry.name);
  }
  return {
    flatFile: null,
    flatReferencesJestPlugin: false,
    flatNeedsVitestConfigIgnore: false,
    legacyReferences: legacyReferences.sort(),
  };
}

export function eslintConfigMutationPlan(
  scan: EslintConfigScan,
  allowLintConfigMutations: boolean,
): EslintConfigMutationPlan {
  if (!allowLintConfigMutations) {
    const notices: string[] = [];
    if (scan.flatReferencesJestPlugin) {
      notices.push(LINT_CONFIG_OPT_IN_NOTICE);
    }
    if (scan.flatNeedsVitestConfigIgnore) {
      notices.push(LINT_CONFIG_VITEST_IGNORE_NOTICE);
    }
    return {
      file: null,
      metaFiles: [],
      notices,
    };
  }
  if (
    scan.flatFile !== null &&
    (scan.flatReferencesJestPlugin || scan.flatNeedsVitestConfigIgnore)
  ) {
    return {
      file: scan.flatFile,
      metaFiles: [scan.flatFile],
      notices: [],
    };
  }
  return {
    file: null,
    metaFiles: [],
    notices: scan.legacyReferences.map(
      (file) =>
        `${file} uses eslint-plugin-jest in a legacy ESLint config, which Parallel Blitz does not migrate.`,
    ),
  };
}

export function addLintConfigFilesToPlan(
  plan: Plan,
  files: readonly string[],
): Plan {
  if (files.length === 0) return plan;
  return {
    ...plan,
    editable: {
      ...plan.editable,
      meta: [...new Set([...plan.editable.meta, ...files])],
    },
  };
}

function loadJestPresets(
  repoRoot: string,
  file: string,
): Record<string, Readonly<Record<string, unknown>>> {
  const repoRequire = createRequire(path.join(repoRoot, "package.json"));
  let plugin: unknown;
  try {
    plugin = repoRequire(JEST_PLUGIN_PACKAGE) as unknown;
  } catch {
    throw new Refusal(
      "unsupported-config",
      `${file} references eslint-plugin-jest, but the package could not be loaded from node_modules`,
    );
  }
  const configs = asJsonObject(asJsonObject(plugin)?.configs) ?? {};
  const presets: Record<string, Readonly<Record<string, unknown>>> = {};
  for (const preset of PRESET_NAMES) {
    const rules = asJsonObject(asJsonObject(configs[preset])?.rules);
    if (rules !== null) presets[preset] = rules;
  }
  return presets;
}

async function rootConfigStillReferencesJest(
  repoRoot: string,
  migratedFile: string,
): Promise<boolean> {
  const entries = await readdir(repoRoot, { withFileTypes: true }).catch(
    () => [],
  );
  for (const entry of entries) {
    if (!entry.isFile() || entry.name === migratedFile) continue;
    if (
      !FLAT_CONFIG_FILES.includes(entry.name) &&
      !LEGACY_CONFIG_PATTERN.test(entry.name)
    ) {
      continue;
    }
    const text = await readFile(path.join(repoRoot, entry.name), "utf8").catch(
      () => "",
    );
    if (referencesJestPluginText(text)) return true;
  }
  return false;
}

function packageFieldStillReferencesJest(packageJson: JsonObject): boolean {
  const fields = Object.fromEntries(
    Object.entries(packageJson).filter(
      ([key]) => key !== "dependencies" && key !== "devDependencies",
    ),
  );
  return referencesJestPluginText(JSON.stringify(fields));
}

function dependencyObject(
  packageJson: JsonObject,
  key: "dependencies" | "devDependencies",
): JsonObject {
  const existing = asJsonObject(packageJson[key]);
  if (existing !== null) return existing;
  const created: JsonObject = {};
  packageJson[key] = created;
  return created;
}

function jsonIndent(text: string): string | number {
  return /\n([ \t]+)"/.exec(text)?.[1] ?? 2;
}

async function updatePackageJson(
  repoRoot: string,
  migratedFile: string,
): Promise<void> {
  const file = path.join(repoRoot, "package.json");
  const text = await readFile(file, "utf8");
  const packageJson = asJsonObject(JSON.parse(text));
  if (packageJson === null) throw new Error("package.json is not an object");
  const devDependencies = dependencyObject(packageJson, "devDependencies");
  setDependencyInOrder(
    devDependencies,
    "@vitest/eslint-plugin",
    VITEST_ESLINT_PLUGIN_VERSION,
  );

  const stillReferenced =
    (await rootConfigStillReferencesJest(repoRoot, migratedFile)) ||
    packageFieldStillReferencesJest(packageJson);
  if (!stillReferenced) {
    for (const key of ["dependencies", "devDependencies"] as const) {
      const dependencies = asJsonObject(packageJson[key]);
      if (dependencies !== null) {
        packageJson[key] = Object.fromEntries(
          Object.entries(dependencies).filter(
            ([name]) => name !== JEST_PLUGIN_PACKAGE,
          ),
        );
      }
    }
  }

  await writeFile(
    file,
    `${JSON.stringify(packageJson, null, jsonIndent(text))}${text.endsWith("\n") ? "\n" : ""}`,
    "utf8",
  );
}

function characterLength(text: string): number {
  return Array.from(text).length;
}

function truncateCharacters(text: string, maximum: number): string {
  const characters = Array.from(text);
  if (characters.length <= maximum) return text;
  if (maximum <= 0) return "";
  if (maximum === 1) return "…";
  return `${characters.slice(0, maximum - 1).join("")}…`;
}

export function migrationNotice(
  file: string,
  migration: EngineMigrationResult,
): string {
  const prefix = `ESLint config updated: ${file} now uses @vitest/eslint-plugin; ${String(migration.carried.length)} rules carried over; dropped (no Vitest equivalent): `;
  const entries = migration.dropped.map(
    (drop) => `jest/${drop.rule} (${drop.reason})`,
  );
  const full = `${prefix}${entries.length === 0 ? "none" : entries.join(", ")}`;
  if (characterLength(full) <= 240) return full;
  const names = migration.dropped.map((drop) => `jest/${drop.rule}`);
  // Naming every dropped rule beats explaining only some of them.
  const allNames = `${prefix}${names.join(", ")}`;
  if (characterLength(allNames) <= 240) return allNames;
  for (let shown = entries.length - 1; shown >= 1; shown -= 1) {
    const remaining = entries.length - shown;
    const listed = entries.slice(0, shown).join(", ");
    const candidate = `${prefix}${listed}, and ${String(remaining)} more`;
    if (characterLength(candidate) <= 240) return candidate;
  }
  for (let shown = names.length - 1; shown >= 1; shown -= 1) {
    const remaining = names.length - shown;
    const candidate = `${prefix}${names.slice(0, shown).join(", ")}${remaining === 0 ? "" : `, and ${String(remaining)} more`}`;
    if (characterLength(candidate) <= 240) return candidate;
  }
  const first = migration.dropped[0];
  if (first === undefined) return full;
  const suffix =
    entries.length === 1 ? "" : `, and ${String(entries.length - 1)} more`;
  const rule = `jest/${first.rule}`;
  const emptyReasonLength = characterLength(`${prefix}${rule} ()${suffix}`);
  const reasonLength = 240 - emptyReasonLength;
  if (reasonLength > 0) {
    return `${prefix}${rule} (${truncateCharacters(first.reason, reasonLength)})${suffix}`;
  }
  return `${prefix}${rule}${suffix}`;
}

function combinedMigrationNotice(
  file: string,
  migration: EngineMigrationResult,
): string {
  const notice = migrationNotice(file, migration);
  const suffix = "; vitest.config.mjs ignored for projectService";
  if (characterLength(`${notice}${suffix}`) <= 240) {
    return `${notice}${suffix}`;
  }
  const droppedCount = migration.dropped.length;
  const summary = `ESLint config updated: ${file} now uses @vitest/eslint-plugin; vitest.config.mjs ignored for projectService; ${String(migration.carried.length)} rules carried over; ${String(droppedCount)} ${droppedCount === 1 ? "rule" : "rules"} dropped (no Vitest equivalent).`;
  return characterLength(summary) <= 240
    ? summary
    : truncateCharacters(summary, 240);
}

export async function applyLintConfigMutation(input: {
  readonly repoRoot: string;
  readonly file: string | null;
  readonly exec: Exec;
  readonly env: RunEnv;
}): Promise<LintConfigMigration | null> {
  if (input.file === null) return null;
  const source = await readFile(insideRepo(input.repoRoot, input.file), "utf8");
  let migration: EngineMigrationResult | null = null;
  let nextSource = source;
  if (eslintConfigReferencesJestPlugin(source)) {
    migration = migrateEslintJestFlatConfig({
      file: input.file,
      source,
      jestPresets: loadJestPresets(input.repoRoot, input.file),
    });
    if (migration !== null) nextSource = migration.source;
  }

  const sourceWithVitestIgnore =
    addVitestConfigIgnoreToEslintFlatConfig(nextSource);
  const addedVitestConfigIgnore = sourceWithVitestIgnore !== null;
  if (sourceWithVitestIgnore !== null) nextSource = sourceWithVitestIgnore;
  if (migration === null && !addedVitestConfigIgnore) return null;

  await writeFile(insideRepo(input.repoRoot, input.file), nextSource, "utf8");
  if (migration !== null) {
    await updatePackageJson(input.repoRoot, input.file);
  }
  if (await hasPrettierConfig(input.repoRoot)) {
    await formatWithInstalledPrettier({
      repoRoot: input.repoRoot,
      exec: input.exec,
      env: input.env,
      files: [input.file],
    });
  }
  if (migration === null) {
    return {
      source: nextSource,
      carried: [],
      dropped: [],
      file: input.file,
      notice:
        "ESLint config updated: added vitest.config.mjs to ignores for projectService.",
    };
  }
  return {
    ...migration,
    source: nextSource,
    file: input.file,
    notice: addedVitestConfigIgnore
      ? combinedMigrationNotice(input.file, migration)
      : migrationNotice(input.file, migration),
  };
}
