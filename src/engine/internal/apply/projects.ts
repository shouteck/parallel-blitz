import path from "node:path";
import type { Plan } from "../../../contracts/index.js";
import {
  pathExists,
  readTextIfExists,
  removeIfExists,
  writeTextIfChanged,
} from "../fs-utils.js";
import { resolveCatalogRange } from "../package-catalog.js";
import { readJestConfig, type JestConfigInfo } from "../jest-config.js";
import { inlineProjectConfig } from "../plan.js";
import { translateTestSelection } from "../test-selection.js";
import {
  jestTypesReferenceOutsideMigration,
  normalizeEnvironment,
  packageJsonDependencyVersion,
  packageJsonHasDependency,
  planUsesJsdomEnvironmentDocblock,
  quote,
  testFilesCallEach,
} from "./common.js";
import { generateVitestConfig } from "./vitest-config.js";
import { migrationVitestRange, rewritePackageJson } from "./package-json.js";
import { rewriteTsconfigTypes } from "./tsconfig-types.js";

function projectConfigForRender(config: JestConfigInfo): JestConfigInfo {
  return { ...config, rootDir: "." };
}

function inlineProjectTestConfig(
  raw: Readonly<Record<string, unknown>>,
  jestVersion: string | null,
): string[] {
  const config = inlineProjectConfig(raw, jestVersion);
  const selection = translateTestSelection(config);
  const lines: string[] = [];
  lines.push("    {");
  lines.push("      test: {");
  lines.push(
    `        environment: ${quote(normalizeEnvironment(config.environment))},`,
  );
  lines.push("        include: [");
  for (const include of selection.include) {
    lines.push(`          ${quote(include)},`);
  }
  lines.push("        ],");
  if (selection.writesExclude) {
    lines.push("        exclude: [");
    lines.push("          ...configDefaults.exclude,");
    for (const exclude of selection.exclude) {
      lines.push(`          ${quote(exclude)},`);
    }
    lines.push("        ],");
  }
  lines.push("      },");
  lines.push("    },");
  return lines;
}

function generateProjectsVitestConfig(
  plan: Plan,
  jestVersion: string | null,
): string {
  const needsConfigDefaults = (plan.jestProjects ?? []).some(
    (project) =>
      project.kind === "inline" &&
      translateTestSelection(inlineProjectConfig(project.config, jestVersion))
        .writesExclude,
  );
  const lines: string[] = [];
  lines.push(
    needsConfigDefaults
      ? 'import { configDefaults, defineConfig } from "vitest/config";'
      : 'import { defineConfig } from "vitest/config";',
  );
  lines.push("");
  lines.push("export default defineConfig({");
  lines.push("  test: {");
  lines.push("    projects: [");
  for (const project of plan.jestProjects ?? []) {
    if (project.kind === "directory") {
      lines.push(`      ${quote(project.directory)},`);
    } else {
      lines.push(
        ...inlineProjectTestConfig(project.config, jestVersion).map((line) =>
          line.length === 0 ? line : `  ${line}`,
        ),
      );
    }
  }
  lines.push("    ],");
  lines.push("  },");
  lines.push("});");
  lines.push("");
  return lines.join("\n");
}

async function readDirectoryProjectConfig(
  repoRoot: string,
  directory: string,
  configPath: string,
): Promise<JestConfigInfo> {
  if (!configPath.endsWith("package.json")) {
    return readJestConfig(repoRoot, configPath, { allowNestedRootDir: true });
  }
  const text = await readTextIfExists(path.join(repoRoot, configPath));
  const packageJson =
    text === null ? {} : (JSON.parse(text) as Record<string, unknown>);
  const raw = packageJson.jest;
  const config = inlineProjectConfig(
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {},
  );
  return { ...config, rootDir: directory, configPath };
}

export async function applyJestProjectsDeterministic(
  repoRoot: string,
  plan: Plan,
  codemod: Set<string>,
  pattern: Set<string>,
  needsRepair: Set<string>,
  notices: Set<string>,
): Promise<{
  codemod: string[];
  pattern: string[];
  needsRepair: string[];
  notices: string[];
}> {
  const rootPackageForVersion = await readTextIfExists(
    path.join(repoRoot, "package.json"),
  );
  const rootPackageJson =
    rootPackageForVersion === null
      ? {}
      : (JSON.parse(rootPackageForVersion) as Record<string, unknown>);
  const declaredRootJestVersion = packageJsonDependencyVersion(
    rootPackageJson,
    "jest",
  );
  const rootJestVersion =
    declaredRootJestVersion === null
      ? null
      : resolveCatalogRange(repoRoot, "jest", declaredRootJestVersion);
  const rootVitestConfigPath = path.join(repoRoot, "vitest.config.mjs");
  if (!(await pathExists(rootVitestConfigPath))) {
    if (
      await writeTextIfChanged(
        rootVitestConfigPath,
        generateProjectsVitestConfig(plan, rootJestVersion),
      )
    ) {
      codemod.add("vitest.config.mjs");
    }
  }

  const vitestMajor = migrationVitestRange(repoRoot, plan).major;
  const projectConfigs: JestConfigInfo[] = [];
  for (const project of plan.jestProjects ?? []) {
    if (project.kind !== "directory") continue;
    const outputPath = path.join(repoRoot, project.vitestConfigPath);
    const configExists = await pathExists(
      path.join(repoRoot, project.configPath),
    );
    if (!configExists) {
      continue;
    }
    const config = await readDirectoryProjectConfig(
      repoRoot,
      project.directory,
      project.configPath,
    );
    projectConfigs.push(config);
    if (!(await pathExists(outputPath))) {
      const contents = generateVitestConfig(
        projectConfigForRender(config),
        plan,
        null,
        false,
        false,
        false,
        false,
        false,
        {},
        true,
        vitestMajor,
        await testFilesCallEach(
          repoRoot,
          plan.editable.tests.filter((file) =>
            file.startsWith(`${project.directory}/`),
          ),
        ),
      );
      if (await writeTextIfChanged(outputPath, contents)) {
        codemod.add(project.vitestConfigPath);
      }
    }
  }

  const inlineConfigs = (plan.jestProjects ?? []).flatMap((project) =>
    project.kind === "inline" ? [inlineProjectConfig(project.config)] : [],
  );
  const usesJsdom =
    [...projectConfigs, ...inlineConfigs].some(
      (config) => normalizeEnvironment(config.environment) === "jsdom",
    ) || (await planUsesJsdomEnvironmentDocblock(repoRoot, plan));
  const filesRemovedByMigration = new Set<string>();
  const rootPackageText = await readTextIfExists(
    path.join(repoRoot, "package.json"),
  );
  const rootConfigPath = plan.editable.config.find(
    (file) =>
      /^jest\.config\.[cm]?[jt]s(?:on)?$/u.test(path.posix.basename(file)) &&
      !file.includes("/"),
  );
  if (rootConfigPath !== undefined) filesRemovedByMigration.add(rootConfigPath);
  const typesJestReferenceFile = await jestTypesReferenceOutsideMigration(
    repoRoot,
    plan,
    filesRemovedByMigration,
  );
  if (rootPackageText !== null) {
    const keepTypesJest =
      typesJestReferenceFile !== null &&
      packageJsonHasDependency(rootPackageJson, "@types/jest");
    const rewritten = rewritePackageJson(
      rootPackageText,
      usesJsdom ? "jsdom" : "node",
      plan.testCommand,
      null,
      new Set<string>(),
      rootConfigPath ?? null,
      "vitest.config.mjs",
      true,
      repoRoot,
      plan.minCiNodeMajor,
      undefined,
      keepTypesJest,
      undefined,
      plan,
    );
    if (keepTypesJest) {
      notices.add(
        `kept @types/jest: ${typesJestReferenceFile} imports jest-extended types outside the test files`,
      );
    }
    if (
      await writeTextIfChanged(path.join(repoRoot, "package.json"), rewritten)
    ) {
      codemod.add("package.json");
    }
  }

  for (const project of plan.jestProjects ?? []) {
    if (project.kind !== "directory") continue;
    filesRemovedByMigration.add(project.configPath);
    const manifest = `${project.directory}/package.json`;
    const manifestText = await readTextIfExists(path.join(repoRoot, manifest));
    if (manifestText === null) continue;
    const localJestConfig = project.configPath.startsWith(
      `${project.directory}/`,
    )
      ? project.configPath.slice(project.directory.length + 1)
      : project.configPath;
    const manifestJson = JSON.parse(manifestText) as Record<string, unknown>;
    const keepTypesJest =
      typesJestReferenceFile !== null &&
      packageJsonHasDependency(manifestJson, "@types/jest");
    const rewritten = rewritePackageJson(
      manifestText,
      "node",
      plan.testCommand,
      null,
      new Set<string>(),
      project.configPath.endsWith("package.json") ? null : localJestConfig,
      "vitest.config.mjs",
      false,
      repoRoot,
      undefined,
      undefined,
      keepTypesJest,
      undefined,
      plan,
    );
    if (keepTypesJest) {
      notices.add(
        `kept @types/jest: ${typesJestReferenceFile} imports jest-extended types outside the test files`,
      );
    }
    if (await writeTextIfChanged(path.join(repoRoot, manifest), rewritten)) {
      codemod.add(manifest);
    }
  }

  for (const relative of plan.editable.config) {
    if (!path.posix.basename(relative).startsWith("tsconfig")) continue;
    const absolute = path.join(repoRoot, relative);
    const text = await readTextIfExists(absolute);
    if (text === null) continue;
    const rewritten = rewriteTsconfigTypes(text, true);
    if (rewritten !== null && (await writeTextIfChanged(absolute, rewritten))) {
      codemod.add(relative);
    }
  }

  for (const relative of filesRemovedByMigration) {
    if (await removeIfExists(path.join(repoRoot, relative))) {
      codemod.add(relative);
    }
  }

  return {
    codemod: [...codemod].sort(),
    pattern: [...pattern].sort(),
    needsRepair: [...needsRepair].sort(),
    notices: [...notices].sort(),
  };
}
