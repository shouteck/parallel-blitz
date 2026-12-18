import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseConfigFileTextToJson } from "typescript";
import { pathExists, readTextIfExists } from "./fs-utils.js";

const SORT_IMPORTS_KEY = String.raw`(?:["']sort-imports["']|(?<![\w-])sort-imports(?![\w-]))`;
const SORT_IMPORTS_VALUE = String.raw`(?:["'](?:error|warn)["']|[12]|\[\s*["'](?:error|warn)["']\s*\])`;
const SORT_IMPORTS_PATTERN = new RegExp(
  String.raw`${SORT_IMPORTS_KEY}\s*:\s*${SORT_IMPORTS_VALUE}(?=\s*[,}\r\n])`,
  "m",
);

const BIOME_CONFIG_FILES = ["biome.json", "biome.jsonc"];

const ESLINT_CONFIG_FILES = [
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
];

function enablesSortImports(text: string): boolean {
  return SORT_IMPORTS_PATTERN.test(text);
}

const EXPLICIT_ANY_KEY = String.raw`(?:["']@typescript-eslint/no-explicit-any["']|(?<![\w-])@typescript-eslint/no-explicit-any(?![\w-]))`;
const EXPLICIT_ANY_VALUE = String.raw`(?:["'](?:off|warn)["']|[01]|\[\s*["'](?:off|warn)["']\s*\]|\[\s*[01]\s*\])`;
const EXPLICIT_ANY_PATTERN = new RegExp(
  String.raw`${EXPLICIT_ANY_KEY}\s*:\s*${EXPLICIT_ANY_VALUE}(?=\s*[,}\r\n])`,
  "m",
);

function eslintAllowsExplicitAny(text: string): boolean {
  return EXPLICIT_ANY_PATTERN.test(text);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function packageJsonHasEslintConfig(file: string): Promise<boolean> {
  const packageText = await readTextIfExists(file);
  if (packageText === null) return false;
  try {
    const packageJson = JSON.parse(packageText) as {
      readonly eslintConfig?: unknown;
    };
    return (
      typeof packageJson.eslintConfig === "object" &&
      packageJson.eslintConfig !== null
    );
  } catch {
    return false;
  }
}

async function lintConfigDirectory(start: string): Promise<string> {
  let directory = path.resolve(start);
  for (;;) {
    for (const file of [...BIOME_CONFIG_FILES, ...ESLINT_CONFIG_FILES]) {
      if (await pathExists(path.join(directory, file))) return directory;
    }
    if (
      await packageJsonHasEslintConfig(path.join(directory, "package.json"))
    ) {
      return directory;
    }
    if (
      (await pathExists(path.join(directory, ".git"))) ||
      (await pathExists(path.join(directory, "pnpm-workspace.yaml")))
    ) {
      return start;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return start;
    directory = parent;
  }
}

function biomeAllowsExplicitAny(file: string, text: string): boolean {
  const parsed = parseConfigFileTextToJson(file, text) as {
    readonly config?: unknown;
    readonly error?: unknown;
  };
  if (parsed.error !== undefined) return false;
  const config = asRecord(parsed.config);
  const linter = asRecord(config?.linter);
  const rules = asRecord(linter?.rules);
  const suspicious = asRecord(rules?.suspicious);
  const rule = suspicious?.noExplicitAny;
  const level = typeof rule === "string" ? rule : asRecord(rule)?.level;
  return level === "off" || level === "warn";
}

async function findConfigDirectory(
  start: string,
  files: readonly string[],
  packageEslintConfig: boolean,
): Promise<string | null> {
  let directory = path.resolve(start);
  for (;;) {
    for (const file of files) {
      if (await pathExists(path.join(directory, file))) return directory;
    }
    if (
      packageEslintConfig &&
      (await packageJsonHasEslintConfig(path.join(directory, "package.json")))
    ) {
      return directory;
    }
    if (
      (await pathExists(path.join(directory, ".git"))) ||
      (await pathExists(path.join(directory, "pnpm-workspace.yaml")))
    ) {
      return null;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function typescriptEslintPresetLevel(
  configDirectory: string,
  text: string,
): boolean {
  if (
    /plugin:@typescript-eslint\/(?:strict|strict-type-checked|all)/.test(text)
  ) {
    return false;
  }
  if (
    !/plugin:@typescript-eslint\/(?:recommended|recommended-type-checked)|tseslint\.configs\.recommended/.test(
      text,
    )
  ) {
    return true;
  }
  try {
    const require = createRequire(path.join(configDirectory, "package.json"));
    const packagePath =
      require.resolve("@typescript-eslint/eslint-plugin/package.json");
    const version = (
      JSON.parse(readFileSync(packagePath, "utf8")) as { version?: unknown }
    ).version;
    const major = Number(
      typeof version === "string" ? version.split(".")[0] : NaN,
    );
    return major <= 5;
  } catch {
    return false;
  }
}

async function eslintConfigAllowsExplicitAny(
  configDirectory: string,
): Promise<boolean> {
  for (const file of ESLINT_CONFIG_FILES) {
    const text = await readTextIfExists(path.join(configDirectory, file));
    if (text !== null) {
      if (new RegExp(String.raw`${EXPLICIT_ANY_KEY}\s*:`, "m").test(text)) {
        return eslintAllowsExplicitAny(text);
      }
      return typescriptEslintPresetLevel(configDirectory, text);
    }
  }
  const packageText = await readTextIfExists(
    path.join(configDirectory, "package.json"),
  );
  if (packageText === null) return true;
  try {
    const eslintConfig = (JSON.parse(packageText) as { eslintConfig?: unknown })
      .eslintConfig;
    const text = JSON.stringify(eslintConfig);
    if (new RegExp(String.raw`${EXPLICIT_ANY_KEY}\s*:`, "m").test(text)) {
      return eslintAllowsExplicitAny(text);
    }
    return typescriptEslintPresetLevel(configDirectory, text);
  } catch {
    return false;
  }
}

export async function repoAllowsExplicitAny(
  repoRoot: string,
): Promise<boolean> {
  const biomeDirectory = await findConfigDirectory(
    repoRoot,
    BIOME_CONFIG_FILES,
    false,
  );
  const eslintDirectory = await findConfigDirectory(
    repoRoot,
    ESLINT_CONFIG_FILES,
    true,
  );
  if (biomeDirectory === null && eslintDirectory === null) return false;
  if (biomeDirectory !== null) {
    let biomeAllows = false;
    for (const file of BIOME_CONFIG_FILES) {
      const text = await readTextIfExists(path.join(biomeDirectory, file));
      if (text !== null) {
        biomeAllows = biomeAllowsExplicitAny(file, text);
        break;
      }
    }
    if (!biomeAllows) return false;
  }
  if (
    eslintDirectory !== null &&
    !(await eslintConfigAllowsExplicitAny(eslintDirectory))
  ) {
    return false;
  }
  return true;
}

export async function repoEnablesDefaultSortImports(
  repoRoot: string,
): Promise<boolean> {
  const configDirectory = await lintConfigDirectory(repoRoot);
  for (const file of ESLINT_CONFIG_FILES) {
    const text = await readTextIfExists(path.join(configDirectory, file));
    if (text !== null && enablesSortImports(text)) return true;
  }
  const packageText = await readTextIfExists(
    path.join(configDirectory, "package.json"),
  );
  if (packageText === null) return false;
  try {
    const packageJson = JSON.parse(packageText) as {
      readonly eslintConfig?: unknown;
    };
    if (
      typeof packageJson.eslintConfig === "object" &&
      packageJson.eslintConfig !== null
    ) {
      return enablesSortImports(JSON.stringify(packageJson.eslintConfig));
    }
  } catch {
    return false;
  }
  return false;
}
