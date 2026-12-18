export interface MigrateInput {
  repoRoot: string;
  publish: { kind: "none" } | { kind: "pr"; token: string; repo: string };
  /** Opt-in: rewrite CI steps that run Jest directly to the Vitest equivalent. Without it, such steps halt the run. */
  allowCiWorkflowMutations?: boolean;
  /** Opt-in: migrate a root flat ESLint config from eslint-plugin-jest to @vitest/eslint-plugin. */
  allowLintConfigMutations?: boolean;
  /** Opt-in: run package scripts chained before the test script before capturing the Jest baseline. */
  runPretestBuild?: boolean;
  /**
   * Migrate one pnpm workspace package whose Jest setup lives only in that
   * package (path relative to the repository root). The run still starts from
   * the repository root: git, CI and the install use the root, everything the
   * migration plans, edits and verifies uses the package.
   */
  packageDir?: string;
  /** Opt-in community rule pack: absolute path of an ES module exporting `rules`. The run is reported as uncertified. */
  communityRules?: string;
  /** Keep a test file that still fails under Vitest in its migrated form, marked with a TODO comment, instead of restoring its Jest version. */
  keepFailingFiles?: boolean;
}
