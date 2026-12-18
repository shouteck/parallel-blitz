import type { Exec, RunReport } from "../contracts/index.js";

import {
  gitArgs,
  gitEnv,
  sanitizePublicText,
  scrubEnv,
} from "../security/index.js";

import { makeExec } from "./exec.js";
import { assertRuntimeNode } from "./preflight.js";
import { PARALLEL_BLITZ_VERSION } from "./version.js";
import { runMigration } from "./migrate.js";

export interface MigrateOptions {
  repoRoot: string;
  publish: { kind: "none" } | { kind: "pr"; token: string; repo: string };
  /** Opt-in: rewrite CI steps that run Jest directly to the Vitest equivalent. Without it, such steps halt the run. */
  allowCiWorkflowMutations?: boolean;
  /** Opt-in: migrate a root flat ESLint config from eslint-plugin-jest to @vitest/eslint-plugin. */
  allowLintConfigMutations?: boolean;
  /** Opt-in: run package scripts chained before the test script before capturing the Jest baseline. */
  runPretestBuild?: boolean;
  /** Migrate one workspace package (path relative to the repository root). */
  packageDir?: string;
  /** Opt-in community rule pack: absolute path of an ES module exporting `rules`. The run is reported as uncertified. */
  communityRules?: string;
  /** Keep failing test files migrated, marked with a TODO comment, instead of restoring them. */
  keepFailingFiles?: boolean;
}

export { PARALLEL_BLITZ_VERSION, assertRuntimeNode };
export {
  detectPretestBuildSteps,
  workspaceDependencyBuildCommand,
  workspaceDependencyBuildDisplay,
} from "./pretest-build.js";
export type { PretestBuildStep } from "./pretest-build.js";
export { safeTitle } from "./pr-body.js";
export { runVerify } from "./verify.js";

export function migrate(opts: MigrateOptions): Promise<RunReport> {
  return runMigration(opts);
}

export function createExec(): Exec {
  return makeExec();
}

function repositoryFromRemote(remote: string): string | null {
  const first = remote.trim().split(/\s+/, 1)[0] ?? "";
  const match =
    /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(
      first,
    );
  const owner = match?.[1];
  const repo = match?.[2];
  return owner === undefined || repo === undefined ? null : `${owner}/${repo}`;
}

export async function inferRepository(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const actionsRepo = env["GITHUB_REPOSITORY"]?.trim();
  if (
    actionsRepo !== undefined &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(actionsRepo)
  ) {
    return actionsRepo;
  }
  const remote = await makeExec().run({
    argv: ["git", ...gitArgs(["remote", "get-url", "origin"])],
    cwd,
    env: gitEnv(scrubEnv(env, "test")).env,
    timeoutMs: 10_000,
  });
  return remote.code === 0 ? repositoryFromRemote(remote.stdout) : null;
}

export function sanitizePublicError(
  text: string,
  secretValues: readonly string[],
): string {
  return sanitizePublicText(text, { secretValues, maxLength: 240 });
}
