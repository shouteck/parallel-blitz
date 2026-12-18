import type { Plan, Roadblock } from "../contracts/index.js";
import { applyDeterministic as applyDeterministicInternal } from "./internal/deterministic.js";
import { setDependencyInOrder as setDependencyInOrderInternal } from "./internal/dependency-order.js";
import { findUndeclaredPackages as findUndeclaredPackagesInternal } from "./internal/undeclared.js";
import {
  planMigration as planMigrationInternal,
  testScriptsRunSameJestCommand as testScriptsRunSameJestCommandInternal,
} from "./internal/plan.js";
import {
  isSupportedModuleNameMapperEntry as isSupportedModuleNameMapperEntryInternal,
  moduleNameMapperRegexPattern as moduleNameMapperRegexPatternInternal,
} from "./internal/module-name-mapper.js";
import { selectsTestFile as selectsTestFileInternal } from "./internal/test-selection.js";
import {
  loadPlaybook as loadPlaybookInternal,
  matchRoadblock as matchRoadblockInternal,
} from "./internal/playbook.js";
import {
  transformTestSource as transformTestSourceInternal,
  type CommunityRule,
  type SourceTransformResult,
  type TransformOptions,
} from "./internal/text-transform.js";

export type { CommunityRule };
import {
  addVitestConfigIgnoreToEslintFlatConfig as addVitestConfigIgnoreToEslintFlatConfigInternal,
  eslintConfigNeedsVitestConfigIgnore as eslintConfigNeedsVitestConfigIgnoreInternal,
  eslintConfigReferencesJestPlugin as eslintConfigReferencesJestPluginInternal,
  ESLINT_JEST_RULE_REGISTRY as ESLINT_JEST_RULE_REGISTRY_INTERNAL,
  migrateEslintJestFlatConfig as migrateEslintJestFlatConfigInternal,
  VITEST_ESLINT_PLUGIN_VERSION as VITEST_ESLINT_PLUGIN_VERSION_INTERNAL,
  VITEST_ESLINT_RULE_NAMES as VITEST_ESLINT_RULE_NAMES_INTERNAL,
} from "./internal/eslint-jest-migration.js";
import {
  discoverWorkspacePackages as discoverWorkspacePackagesInternal,
  generatePackageVitestConfig as generatePackageVitestConfigInternal,
  generateRootVitestWorkspace as generateRootVitestWorkspaceInternal,
  planWorkspaceConfigGeneration as planWorkspaceConfigGenerationInternal,
  writeWorkspaceConfigGenerationPlan as writeWorkspaceConfigGenerationPlanInternal,
  type GeneratePackageVitestConfigOptions,
  type WorkspaceConfigGenerationOptions,
  type WorkspaceConfigGenerationPlan,
  type WorkspaceDiscoveryOptions,
  type WorkspacePackage,
} from "./internal/workspace-config.js";

export { workspaceVitestRange } from "./internal/package-catalog.js";
export {
  migrationVitestRange,
  type MigrationNodeFacts,
  type MigrationVitestRange,
} from "./internal/apply/package-json.js";

export function planMigration(
  repoRoot: string,
  options?: {
    ciCoverage?: boolean;
    minCiNodeMajor?: number;
    nodeBelowVitest5?: string;
  },
): Promise<Plan> {
  return planMigrationInternal(repoRoot, options);
}

export function testScriptsRunSameJestCommand(
  testScript: string | undefined,
  siblingScript: string | undefined,
): boolean {
  return testScriptsRunSameJestCommandInternal(testScript, siblingScript);
}

export function selectsTestFile(
  path: string,
  config: Parameters<typeof selectsTestFileInternal>[1],
): boolean {
  return selectsTestFileInternal(path, config);
}

export function isSupportedModuleNameMapperEntry(
  key: string,
  value: unknown,
): boolean {
  return isSupportedModuleNameMapperEntryInternal(key, value);
}

export function moduleNameMapperRegexPattern(key: string): string {
  return moduleNameMapperRegexPatternInternal(key);
}

export function findUndeclaredPackages(repoRoot: string): Promise<string[]> {
  return findUndeclaredPackagesInternal(repoRoot);
}

export function setDependencyInOrder(
  record: Record<string, unknown>,
  name: string,
  version: string,
): void {
  setDependencyInOrderInternal(record, name, version);
}

export function applyDeterministic(
  repoRoot: string,
  plan: Plan,
  options: { readonly communityRules?: readonly CommunityRule[] } = {},
): Promise<{
  codemod: string[];
  pattern: string[];
  needsRepair: string[];
  notices: string[];
}> {
  return applyDeterministicInternal(repoRoot, plan, options);
}

export function transformTestSourceForCheck(
  input: string,
  filePath: string,
  options?: TransformOptions,
): SourceTransformResult {
  return transformTestSourceInternal(input, filePath, options);
}

export function migrateEslintJestFlatConfig(
  input: Parameters<typeof migrateEslintJestFlatConfigInternal>[0],
): ReturnType<typeof migrateEslintJestFlatConfigInternal> {
  return migrateEslintJestFlatConfigInternal(input);
}

export function migrateEslintJestFlatConfigForCheck(
  input: Parameters<typeof migrateEslintJestFlatConfigInternal>[0],
): ReturnType<typeof migrateEslintJestFlatConfigInternal> {
  return migrateEslintJestFlatConfig(input);
}

export function eslintConfigReferencesJestPlugin(source: string): boolean {
  return eslintConfigReferencesJestPluginInternal(source);
}

export function eslintConfigNeedsVitestConfigIgnore(source: string): boolean {
  return eslintConfigNeedsVitestConfigIgnoreInternal(source);
}

export function addVitestConfigIgnoreToEslintFlatConfig(
  source: string,
): string | null {
  return addVitestConfigIgnoreToEslintFlatConfigInternal(source);
}

export const VITEST_ESLINT_PLUGIN_VERSION: string =
  VITEST_ESLINT_PLUGIN_VERSION_INTERNAL;
export const VITEST_ESLINT_RULE_NAMES: readonly string[] =
  VITEST_ESLINT_RULE_NAMES_INTERNAL;
export const ESLINT_JEST_RULE_REGISTRY: typeof ESLINT_JEST_RULE_REGISTRY_INTERNAL =
  ESLINT_JEST_RULE_REGISTRY_INTERNAL;

export function loadPlaybook(dir: string): Promise<Roadblock[]> {
  return loadPlaybookInternal(dir);
}

export function matchRoadblock(
  runnerOutput: string,
  playbook: readonly Roadblock[],
  testSource?: string,
): Roadblock | null {
  return matchRoadblockInternal(runnerOutput, playbook, testSource);
}

export function discoverWorkspacePackages(
  repoRoot: string,
  options?: WorkspaceDiscoveryOptions,
): Promise<WorkspacePackage[]> {
  return discoverWorkspacePackagesInternal(repoRoot, options);
}

export function generatePackageVitestConfig(
  pkg: WorkspacePackage,
  options?: GeneratePackageVitestConfigOptions,
): Promise<string> {
  return generatePackageVitestConfigInternal(pkg, options);
}

export function generateRootVitestWorkspace(
  repoRoot: string,
  configPaths: readonly string[],
): string {
  return generateRootVitestWorkspaceInternal(repoRoot, configPaths);
}

export function planWorkspaceConfigGeneration(
  repoRoot: string,
  options?: WorkspaceConfigGenerationOptions,
): Promise<WorkspaceConfigGenerationPlan> {
  return planWorkspaceConfigGenerationInternal(repoRoot, options);
}

export function writeWorkspaceConfigGenerationPlan(
  plan: WorkspaceConfigGenerationPlan,
): Promise<{
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
}> {
  return writeWorkspaceConfigGenerationPlanInternal(plan);
}

export type {
  GeneratePackageVitestConfigOptions,
  WorkspaceConfigGenerationOptions,
  WorkspaceConfigGenerationPlan,
  WorkspaceDiscoveryOptions,
  WorkspacePackage,
} from "./internal/workspace-config.js";
