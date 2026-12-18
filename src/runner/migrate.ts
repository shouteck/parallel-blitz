import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Baseline, Plan, RunEnv, RunReport } from "../contracts/index.js";
import {
  applyDeterministic,
  discoverWorkspacePackages,
  loadPlaybook,
  matchRoadblock,
  planMigration,
} from "../engine/index.js";
import {
  gitArgs,
  gitEnv,
  sanitizePublicText,
  scrubEnv,
} from "../security/index.js";
import {
  assertionNotes,
  captureBaseline,
  checkGates,
  medianVitestRuntime,
  parseKey,
  runVitest,
} from "../verifier/index.js";
import type { VitestRun } from "../verifier/index.js";

import {
  applyWorkflowRewrites,
  detectCiBuildStepsBeforeTest,
  findCiProblems,
  workflowJestRewrites,
} from "./ci-commands.js";
import {
  addLintConfigFilesToPlan,
  applyLintConfigMutation,
  eslintConfigMutationPlan,
  scanEslintConfigs,
} from "./eslint-config.js";
import { communityRulesNotice, loadCommunityRules } from "./community-rules.js";
import { makeExec } from "./exec.js";
import { publishPullRequest } from "./github.js";
import {
  detectPackageManager,
  installDependencies,
  lockfileLessInstallNotice,
  updateLockfileAndReinstall,
} from "./package-manager.js";
import type { PackageManager } from "./package-manager.js";
import {
  assertCiNodeVersionsInScope,
  assertRuntimeNodeForVitest,
  assertCleanWorktree,
  assertRepositoryRoot,
  assertRuntimeNode,
  assertWorkspacePackage,
  assertNodeModulesUntracked,
  nodeBelowVitest5,
} from "./preflight.js";
import { insideRepo } from "./paths.js";
import {
  detectPretestBuildSteps,
  PRETEST_BUILD_TIMEOUT_MS,
  pretestBuildFailure,
  runPretestBuildSteps,
  workspaceDependencyBuildCommand,
  workspaceDependencyBuildDisplay,
} from "./pretest-build.js";
import { applyStyle, captureStyle } from "./style.js";
import type { MigrateInput } from "./types.js";
import {
  captureUndeclared,
  restoreUndeclared,
  withKeptTypesNode,
} from "./undeclared.js";
import { headCommit, saveRunState, TODO_MARKER } from "./verify.js";
import { PARALLEL_BLITZ_VERSION } from "./version.js";

const GIT_TIMEOUT_MS = 30_000;
const NO_RULE_REASON =
  "still fails under Vitest after migration and no engine rule covers the failure";

/** The first line of a file's Vitest output that names the failure. */
function firstFailureLine(output: string): string | null {
  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (/\b(?:Error|AssertionError|expected)\b/.test(trimmed))
      return trimmed.slice(0, 160);
  }
  return null;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function assertionNotice(prefix: string, labels: readonly string[]): string {
  const textLength = (text: string) => Array.from(text).length;
  const complete = `${prefix}${labels.join("; ")}.`;
  if (textLength(complete) <= 240) return complete;
  for (let shown = labels.length - 1; shown >= 1; shown -= 1) {
    const remaining = labels.length - shown;
    const candidate = `${prefix}${labels.slice(0, shown).join("; ")}; and ${String(remaining)} more`;
    if (textLength(candidate) <= 240) return candidate;
  }
  return `${prefix.slice(0, -2)} for ${String(labels.length)} tests.`;
}

function varyingAssertionNotice(labels: readonly string[]): string {
  return assertionNotice(
    "Assertion counts varied across Jest baseline runs, so these tests were not compared by count: ",
    labels,
  );
}

const GAINED_NOTICE_LIMIT = 10;

// One explanatory notice, then one notice per test so every name survives the
// 240-character notice limit.
function gainedAssertionNotices(labels: readonly string[]): string[] {
  const shown = labels.slice(0, GAINED_NOTICE_LIMIT);
  const notices = [
    "Vitest ran assertions in tests where Jest ran none; each passed in both runners. This usually means the test returned early under Jest because its environment lacks a global Vitest's provides (for example TextEncoder in jsdom).",
    ...shown.map((label) => `Assertions ran only under Vitest: ${label}`),
  ];
  if (labels.length > shown.length) {
    notices.push(
      `Assertions ran only under Vitest in ${String(labels.length - shown.length)} more tests; the run report lists them all.`,
    );
  }
  return notices;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const center = sorted[middle] ?? 0;
  if (sorted.length % 2 === 1) return center;
  const lower = sorted[middle - 1] ?? center;
  return (lower + center) / 2;
}

async function captureOriginalTestBytes(
  repoRoot: string,
  files: readonly string[],
): Promise<Map<string, Buffer>> {
  const originals = new Map<string, Buffer>();
  for (const file of files) {
    originals.set(file, await readFile(insideRepo(repoRoot, file)));
  }
  return originals;
}

function playbookDirectory(): string {
  const candidates = [
    new URL("./playbook/", import.meta.url),
    new URL("../../playbook/", import.meta.url),
    new URL("../playbook/", import.meta.url),
  ];
  for (const candidate of candidates) {
    const path = fileURLToPath(candidate);
    if (existsSync(path)) return path;
  }
  const fallback = candidates[1] ?? candidates[0];
  if (fallback === undefined)
    throw new Error("playbook path could not be resolved");
  return fileURLToPath(fallback);
}

async function gitOutput(
  repoRoot: string,
  env: RunEnv,
  args: readonly string[],
): Promise<string> {
  const exec = makeExec();
  const result = await exec.run({
    argv: ["git", ...gitArgs(args)],
    cwd: repoRoot,
    env: gitEnv(env).env,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  if (result.code !== 0 || result.timedOut) {
    throw new Error(
      `git ${args.join(" ")} failed: ${(result.stderr || result.stdout).trim()}`,
    );
  }
  return result.stdout;
}

function splitGitLines(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageNameFromJson(packageJsonText: string): string | null {
  try {
    const parsed: unknown = JSON.parse(packageJsonText);
    if (!isRecord(parsed)) return null;
    const name = parsed["name"];
    return typeof name === "string" && name !== "" ? name : null;
  } catch {
    return null;
  }
}

async function readPackageJson(repoRoot: string): Promise<unknown> {
  const parsed: unknown = JSON.parse(
    await readFile(insideRepo(repoRoot, "package.json"), "utf8"),
  );
  return parsed;
}

function packageDependencyNames(packageJson: unknown): Set<string> {
  const names = new Set<string>();
  if (!isRecord(packageJson)) return names;
  for (const key of ["dependencies", "devDependencies"] as const) {
    const dependencies = packageJson[key];
    if (!isRecord(dependencies)) continue;
    for (const name of Object.keys(dependencies)) names.add(name);
  }
  return names;
}

function packageManagerTestCommand(
  manager: PackageManager,
  plan: Plan,
): string {
  const script = plan.testCommand.script ?? "test";
  return script === "test"
    ? `${manager.kind} test`
    : `${manager.kind} run ${script}`;
}

function evidenceJestConfigFile(
  plan: Plan,
  packageJsonBeforeMigration: unknown,
): string | null {
  if (plan.testCommand.jestConfigFile !== undefined) {
    return plan.testCommand.jestConfigFile;
  }
  const discovered = plan.editable.config.find((file) =>
    /(?:^|\/)jest\.config\.(?:json|js|cjs|mjs|ts)$/.test(file),
  );
  if (discovered !== undefined) return discovered;
  if (
    isRecord(packageJsonBeforeMigration) &&
    isRecord(packageJsonBeforeMigration["jest"])
  ) {
    return "package.json#jest";
  }
  return null;
}

async function documentationJestMentions(
  repoRoot: string,
  env: RunEnv,
): Promise<{ file: string; line: number }[]> {
  const files = splitGitLines(
    await gitOutput(repoRoot, env, ["ls-files", "*.md", "*.mdx"]),
  );
  const mentions: { file: string; line: number }[] = [];
  for (const file of files) {
    const basename = file.split("/").pop() ?? file;
    if (basename.startsWith("CHANGELOG")) continue;
    let text: string;
    try {
      text = await readFile(insideRepo(repoRoot, file), "utf8");
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (/\bjest\b/i.test(line)) {
        mentions.push({ file, line: index + 1 });
      }
    }
  }
  return mentions;
}

async function changedFiles(repoRoot: string, env: RunEnv): Promise<string[]> {
  const tracked = splitGitLines(
    await gitOutput(repoRoot, env, ["diff", "--name-only"]),
  );
  const untracked = splitGitLines(
    await gitOutput(repoRoot, env, [
      "ls-files",
      "--others",
      "--exclude-standard",
    ]),
  );
  const ownTarball = `parallel-blitz-${PARALLEL_BLITZ_VERSION}.tgz`;
  return unique(
    [...tracked, ...untracked].filter((file) => file !== ownTarball),
  ).sort();
}

const WORKSPACE_ROOT_LOCKFILES = new Set(["pnpm-lock.yaml"]);

/**
 * Changed files as the migration sees them: relative to its root. For a
 * workspace package run, git reports repository paths; files inside the
 * package lose the package prefix, the root lockfile is reported apart, and
 * anything else is outside the migration's scope.
 */
async function projectChangedFiles(
  gitRoot: string,
  packageDir: string | null,
  env: RunEnv,
): Promise<{ inside: string[]; outside: string[]; rootLockfile: string[] }> {
  const all = await changedFiles(gitRoot, env);
  if (packageDir === null)
    return { inside: all, outside: [], rootLockfile: [] };
  const prefix = `${packageDir}/`;
  const inside: string[] = [];
  const outside: string[] = [];
  const rootLockfile: string[] = [];
  for (const file of all) {
    if (file.startsWith(prefix)) inside.push(file.slice(prefix.length));
    else if (WORKSPACE_ROOT_LOCKFILES.has(file)) rootLockfile.push(file);
    else outside.push(file);
  }
  return { inside, outside, rootLockfile };
}

function secretValues(opts: MigrateInput): string[] {
  return opts.publish.kind === "pr" && opts.publish.token !== ""
    ? [opts.publish.token]
    : [];
}

interface StopInput {
  readonly repoRoot: string;
  readonly env: RunEnv;
  readonly files: readonly string[];
  readonly originals: ReadonlyMap<string, Buffer>;
  readonly plan: Plan;
  readonly playbookRoot: string;
  readonly secretValues: readonly string[];
  readonly vitest: VitestRun;
  /** Keep the migrated version and mark it with a TODO comment instead of restoring the Jest version. */
  readonly keepFailing: boolean;
}

/**
 * Files that still fail under Vitest after the deterministic migration are
 * reported as stopped. By default they are restored to their Jest version;
 * with keepFailing the migrated version stays, with a TODO comment on top, so
 * a partial migration is still usable. A matching playbook roadblock supplies
 * the reason; otherwise the first failure line or the generic reason is used.
 */
/**
 * Files whose Vitest failures are exactly tests that already failed under Jest.
 * A file that fails for another reason (a new failure, or a file-level error
 * with no failed test) is not included.
 */
function filesFailingAsUnderJest(
  baseline: Baseline,
  vitest: VitestRun,
): Set<string> {
  const failedByFile = new Map<string, boolean>();
  for (const [key, status] of vitest.tests) {
    if (status !== "failed") continue;
    const file = parseKey(key)?.file;
    if (file === undefined) continue;
    const before = baseline.tests.get(key) === "failed";
    failedByFile.set(file, (failedByFile.get(file) ?? true) && before);
  }
  return new Set(
    unique(vitest.failingFiles).filter(
      (file) => failedByFile.get(file) === true,
    ),
  );
}

async function stopFailingFiles(input: StopInput): Promise<{
  readonly stopped: { file: string; reason: string }[];
  readonly vitest: VitestRun;
}> {
  const playbook = await loadPlaybook(input.playbookRoot);
  const stopped: { file: string; reason: string }[] = [];
  for (const file of input.files) {
    const path = insideRepo(input.repoRoot, file);
    const runnerOutput = input.vitest.outputByFile.get(file) ?? "";
    const testSource = await readFile(path, "utf8");
    const rule = matchRoadblock(runnerOutput, playbook, testSource);
    const failureLine = firstFailureLine(runnerOutput);
    let reason =
      input.keepFailing && failureLine !== null
        ? `fails under Vitest: ${failureLine}`
        : NO_RULE_REASON;
    if (rule?.stopReason !== undefined) {
      const subject = rule.matchSource === true ? testSource : runnerOutput;
      const captured =
        new RegExp(rule.signature.pattern, rule.signature.flags).exec(
          subject,
        )?.[1] ?? "";
      const safeCaptured = sanitizePublicText(captured, {
        secretValues: input.secretValues,
        maxLength: 80,
      });
      reason = rule.stopReason.split("$1").join(safeCaptured);
    }
    const publicReason = sanitizePublicText(reason, {
      secretValues: input.secretValues,
      maxLength: 240,
    });
    if (input.keepFailing) {
      if (!testSource.includes(TODO_MARKER)) {
        // A shebang must stay on the first line.
        const shebang = /^#![^\n]*\n/.exec(testSource)?.[0] ?? "";
        await writeFile(
          path,
          `${shebang}// ${TODO_MARKER}: ${publicReason.replaceAll("*/", "* /")}\n${testSource.slice(shebang.length)}`,
          "utf8",
        );
      }
    } else {
      const original = input.originals.get(file);
      if (original !== undefined) await writeFile(path, original);
    }
    stopped.push({ file, reason: publicReason });
  }
  const vitest =
    stopped.length > 0 && !input.keepFailing
      ? await runVitest(input.repoRoot, input.plan, makeExec(), input.env)
      : input.vitest;
  return { stopped, vitest };
}

export async function runMigration(opts: MigrateInput): Promise<RunReport> {
  const exec = makeExec();
  assertRuntimeNode();
  const gitRoot = opts.repoRoot;
  await assertRepositoryRoot(gitRoot, exec);
  await assertCleanWorktree(gitRoot, exec);
  const baseCommit = await headCommit(gitRoot);
  await assertNodeModulesUntracked(gitRoot, exec);
  const packageDir =
    opts.packageDir === undefined
      ? null
      : await assertWorkspacePackage(
          gitRoot,
          opts.packageDir,
          (await discoverWorkspacePackages(gitRoot)).map((pkg) => pkg.dir),
        );
  // The migration's own root: the repository, or the one workspace package
  // given as the package directory. Git, CI and the install always use gitRoot.
  const root = packageDir === null ? gitRoot : join(gitRoot, packageDir);
  const notices: string[] = [];
  const ciNode = await assertCiNodeVersionsInScope(gitRoot);
  if (ciNode.notice !== null) notices.push(ciNode.notice);
  const minCiNodeMajor = ciNode.lowestConcreteMajor === 18 ? 18 : undefined;
  if (minCiNodeMajor === 18) {
    notices.push(
      sanitizePublicText(
        "CI tests Node 18, so Vitest 3.1 is pinned (Vitest 3.2+ allows Vite 7 and Vitest 4 needs Node 20+).",
        { secretValues: secretValues(opts), maxLength: 240 },
      ),
    );
  }

  const eslintScan = await scanEslintConfigs(root);
  const lintConfigMutation = eslintConfigMutationPlan(
    eslintScan,
    opts.allowLintConfigMutations === true,
  );
  for (const notice of lintConfigMutation.notices) {
    notices.push(
      sanitizePublicText(notice, {
        secretValues: secretValues(opts),
        maxLength: 240,
      }),
    );
  }

  // Opt-in only: CI steps that run Jest directly are rewritten to the Vitest
  // equivalent instead of halting. Without the flag nothing here runs.
  const workflowRewrites =
    opts.allowCiWorkflowMutations === true
      ? await workflowJestRewrites(gitRoot)
      : [];
  const ciCoverageRequested = workflowRewrites.some(
    (rewrite) => rewrite.coverage,
  );
  const vitest4Node =
    minCiNodeMajor === 18
      ? null
      : await nodeBelowVitest5(gitRoot, ciNode.concreteSpecs);
  const node18PlanOption = {
    ...(minCiNodeMajor === undefined ? {} : { minCiNodeMajor }),
    ...(vitest4Node === null ? {} : { nodeBelowVitest5: vitest4Node }),
  };
  let plannedMigration = await planMigration(
    root,
    ciCoverageRequested
      ? { ciCoverage: true, ...node18PlanOption }
      : Object.keys(node18PlanOption).length === 0
        ? undefined
        : node18PlanOption,
  );
  const ciProblemsBeforeMigration = await findCiProblems(
    gitRoot,
    plannedMigration.testCommand.script,
  );
  const coveragePassthrough =
    !ciCoverageRequested &&
    ciProblemsBeforeMigration.some((row) => row.flag === "--coverage");
  if (coveragePassthrough) {
    plannedMigration = await planMigration(root, {
      ciCoverage: true,
      ...node18PlanOption,
    });
    notices.push(
      sanitizePublicText(
        "CI passes --coverage to the test script, so Vitest coverage is configured from the Jest coverage settings, with Jest's defaults where none are set.",
        { secretValues: secretValues(opts), maxLength: 240 },
      ),
    );
  }
  const workflowFiles = unique(workflowRewrites.map((rewrite) => rewrite.file));
  const workflowPlan =
    workflowFiles.length === 0
      ? plannedMigration
      : {
          ...plannedMigration,
          editable: {
            ...plannedMigration.editable,
            meta: unique([...plannedMigration.editable.meta, ...workflowFiles]),
          },
        };
  const plan = addLintConfigFilesToPlan(
    workflowPlan,
    lintConfigMutation.metaFiles,
  );
  const junitOutputFile = plan.testCommand.junitOutputFile;
  if (typeof junitOutputFile === "string") {
    notices.push(
      sanitizePublicText(
        `JUnit XML now comes from Vitest's junit reporter at ${junitOutputFile}. Testcase classnames are file paths and names read \`describe > test\`, so tools that group by jest-junit's classname will show a different grouping.`,
        { secretValues: secretValues(opts), maxLength: 240 },
      ),
    );
  }
  const installEnv = scrubEnv(process.env, "install");
  const manager: PackageManager = await detectPackageManager(gitRoot);
  const lockfileLessNotice = lockfileLessInstallNotice(manager);
  if (lockfileLessNotice !== null) {
    notices.push(
      sanitizePublicText(lockfileLessNotice, {
        secretValues: secretValues(opts),
        maxLength: 240,
      }),
    );
  }
  await installDependencies(gitRoot, exec, installEnv, manager);
  const testEnv = scrubEnv(process.env, "test");
  const packageJsonText = await readFile(
    insideRepo(root, "package.json"),
    "utf8",
  );
  const packageName =
    packageDir === null ? null : packageNameFromJson(packageJsonText);
  // Only pnpm can build a package's workspace dependencies in one command;
  // elsewhere they are expected to be built already.
  if (
    packageName !== null &&
    manager.kind === "pnpm" &&
    opts.runPretestBuild === true
  ) {
    const command = workspaceDependencyBuildCommand(manager, packageName);
    const display = workspaceDependencyBuildDisplay(packageName);
    const result = await exec.run({
      argv: command.argv,
      cwd: gitRoot,
      env: { ...testEnv.env, ...plan.testCommand.env, ...command.env },
      timeoutMs: PRETEST_BUILD_TIMEOUT_MS,
    });
    notices.push(
      sanitizePublicText(
        result.code !== 0 || result.timedOut
          ? `${pretestBuildFailure(display, result).detail}; Jest ran without it.`
          : `Workspace dependency build ran before the Jest baseline: \`${display}\`.`,
        { secretValues: secretValues(opts), maxLength: 400 },
      ),
    );
  }
  const detectedPretestSteps = detectPretestBuildSteps(
    packageJsonText,
    plan.testCommand.script ?? "test",
    { includeChained: opts.runPretestBuild === true },
  );
  const ciBuildScripts =
    packageDir === null
      ? await detectCiBuildStepsBeforeTest(
          gitRoot,
          packageJsonText,
          plan.testCommand.script ?? "test",
          { runPretestBuild: opts.runPretestBuild === true },
        )
      : [];
  const detectedScripts = new Set(
    detectedPretestSteps.map((step) => step.script),
  );
  const pretestSteps = [
    ...detectedPretestSteps,
    ...ciBuildScripts
      .filter((script) => !detectedScripts.has(script))
      .map((script) => ({ script, source: "ci" as const })),
  ];
  const pretest = await runPretestBuildSteps({
    repoRoot: root,
    steps: pretestSteps,
    manager,
    exec,
    env: {
      env: { ...testEnv.env, ...plan.testCommand.env },
    },
  });
  for (const [index, command] of pretest.executed.entries()) {
    const step = pretestSteps[index];
    if (step === undefined) continue;
    notices.push(
      sanitizePublicText(
        step.source === "hook"
          ? `Pre-test build step ran before the Jest baseline: \`${command}\` (${step.script} hook).`
          : step.source === "ci"
            ? `CI build step ran before the Jest baseline: \`${command}\`.`
            : `Pre-test build step ran before the Jest baseline: \`${command}\`.`,
        { secretValues: secretValues(opts), maxLength: 240 },
      ),
    );
  }
  if (pretest.failure !== null) {
    notices.push(
      sanitizePublicText(`${pretest.failure}; Jest ran without it.`, {
        secretValues: secretValues(opts),
        maxLength: 400,
      }),
    );
  }
  const baseline = await captureBaseline(root, plan, exec, testEnv);
  for (const note of baseline.notes ?? []) {
    notices.push(
      sanitizePublicText(`Jest baseline: ${note}.`, {
        secretValues: secretValues(opts),
        maxLength: 400,
      }),
    );
  }
  const style = await captureStyle(root, plan, exec, testEnv, gitRoot);
  const originals = await captureOriginalTestBytes(root, plan.editable.tests);

  const packageJsonBeforeMigration = await readPackageJson(root);
  const packageNamesBeforeMigration = packageDependencyNames(
    packageJsonBeforeMigration,
  );
  // pnpm keeps each workspace package's node_modules strict, so a package
  // cannot lean on modules that only arrived with Jest.
  const undeclared =
    packageDir === null
      ? await captureUndeclared(root)
      : {
          versions: new Map<string, string>(),
          lockfile: null,
          lockfileBytes: null,
        };
  const migrationPlan = withKeptTypesNode(plan, undeclared);
  assertRuntimeNodeForVitest(root, migrationPlan);
  const lintMigration = await applyLintConfigMutation({
    repoRoot: root,
    file: lintConfigMutation.file,
    exec,
    env: testEnv,
  });
  if (lintMigration !== null) {
    notices.push(
      sanitizePublicText(lintMigration.notice, {
        secretValues: secretValues(opts),
        maxLength: 240,
      }),
    );
  }

  await applyWorkflowRewrites(gitRoot, workflowRewrites);
  for (const rewrite of workflowRewrites) {
    notices.push(
      sanitizePublicText(
        `CI workflow updated: ${rewrite.file}:${String(rewrite.line)} \`${rewrite.before.trim()}\` became \`${rewrite.after.trim()}\`.`,
        { secretValues: secretValues(opts), maxLength: 240 },
      ),
    );
  }
  const ciStopped = (
    await findCiProblems(gitRoot, plan.testCommand.script, {
      coveragePlanned: plan.testCommand.ciCoverage === true,
      ...(plan.jestCoexist === undefined
        ? {}
        : { jestCoexist: plan.jestCoexist }),
    })
  ).map((row) => ({
    file: row.file,
    reason: sanitizePublicText(row.reason, {
      secretValues: secretValues(opts),
      maxLength: 240,
    }),
  }));
  const communityRules =
    opts.communityRules === undefined
      ? []
      : await loadCommunityRules(opts.communityRules);
  if (communityRules.length > 0)
    notices.push(communityRulesNotice(communityRules));
  const deterministic = await applyDeterministic(
    root,
    migrationPlan,
    communityRules.length > 0 ? { communityRules } : {},
  );
  for (const notice of deterministic.notices) {
    notices.push(
      sanitizePublicText(notice, {
        secretValues: secretValues(opts),
        maxLength: 240,
      }),
    );
  }
  const rootPackageJsonChanged =
    (await readFile(insideRepo(root, "package.json"), "utf8")) !==
    packageJsonText;
  const changedPackageJsons = unique([
    ...deterministic.codemod.filter(
      (file) => file === "package.json" || file.endsWith("/package.json"),
    ),
    ...(rootPackageJsonChanged ? ["package.json"] : []),
  ]);
  for (const notice of await updateLockfileAndReinstall(
    gitRoot,
    exec,
    installEnv,
    manager,
    {
      changedPackageJsons: changedPackageJsons.map((file) =>
        packageDir === null ? file : `${packageDir}/${file}`,
      ),
    },
  )) {
    notices.push(
      sanitizePublicText(notice, {
        secretValues: secretValues(opts),
        maxLength: 240,
      }),
    );
  }
  const undeclaredRestore = await restoreUndeclared(
    root,
    undeclared,
    exec,
    installEnv,
    manager,
    changedPackageJsons,
  );
  const keptPackages = undeclaredRestore.keptPackages;
  for (const notice of undeclaredRestore.lockfileNotices) {
    notices.push(
      sanitizePublicText(notice, {
        secretValues: secretValues(opts),
        maxLength: 240,
      }),
    );
  }
  const packageNamesAfterMigration = packageDependencyNames(
    await readPackageJson(root),
  );
  const removedPackages = [...packageNamesBeforeMigration]
    .filter((name) => !packageNamesAfterMigration.has(name))
    .sort();

  let vitest = await runVitest(root, plan, exec, testEnv);
  const alreadyFailing = filesFailingAsUnderJest(baseline, vitest);
  const failingFiles = unique(vitest.failingFiles).filter(
    (file) => !alreadyFailing.has(file),
  );
  if (alreadyFailing.size > 0) {
    notices.push(
      sanitizePublicText(
        `Left migrated without a TODO because their failures already happened under Jest: ${[...alreadyFailing].sort().join(", ")}.`,
        { secretValues: secretValues(opts), maxLength: 400 },
      ),
    );
  }
  // Jest config parts with no exact Vitest translation are left out of the
  // Vitest config (with a TODO there) and listed, so the run is a draft.
  const configGaps = (plan.configGaps ?? []).map((gap) => ({
    file: gap.file,
    reason: sanitizePublicText(
      `${gap.setting} was left out of the Vitest config: ${gap.reason}`,
      { secretValues: secretValues(opts), maxLength: 240 },
    ),
  }));
  let stopped: { file: string; reason: string }[] = [
    ...ciStopped,
    ...configGaps,
  ];
  const secrets = secretValues(opts);

  if (failingFiles.length > 0) {
    const result = await stopFailingFiles({
      repoRoot: root,
      env: testEnv,
      files: failingFiles,
      originals,
      plan,
      playbookRoot: playbookDirectory(),
      secretValues: secrets,
      vitest,
      keepFailing: opts.keepFailingFiles === true,
    });
    stopped = [...ciStopped, ...configGaps, ...result.stopped];
    vitest = result.vitest;
  }

  const preStyleChanged = (
    await projectChangedFiles(gitRoot, packageDir, testEnv)
  ).inside;
  const styled = await applyStyle({
    repoRoot: root,
    gitRoot,
    plan,
    exec,
    env: testEnv,
    baseline: style,
    changedFiles: preStyleChanged,
    stopped,
    secretValues: secrets,
  });
  stopped = [...stopped, ...styled.stopped];
  if (styled.byteChanged) {
    vitest = await runVitest(root, plan, exec, testEnv);
  }

  const changed = await projectChangedFiles(gitRoot, packageDir, testEnv);
  const filesChanged = changed.inside;
  for (const file of changed.outside) {
    stopped.push({
      file,
      reason: "changed outside the migrated workspace package",
    });
  }
  const editableFiles = new Set([
    ...plan.editable.tests,
    ...plan.editable.setup,
    ...plan.editable.snapshots,
    ...plan.editable.config,
    ...plan.editable.meta,
  ]);
  const gates = await checkGates({
    repoRoot: root,
    baseline,
    vitest,
    plan,
    changedFiles: filesChanged,
    exec,
    env: testEnv,
  });
  const publicGates = gates.map((gate) => ({
    ...gate,
    detail: sanitizePublicText(gate.detail, {
      secretValues: secrets,
      maxLength: 240,
    }),
  }));
  const vitestMs = await medianVitestRuntime(root, plan, exec, testEnv);
  const runtimes = {
    jestMs: median(baseline.runtimesMs),
    vitestMs,
  };
  const outcome =
    stopped.length === 0 && gates.every((gate) => gate.pass)
      ? "green"
      : "draft";
  const assertionNotesForReport = assertionNotes(vitest) ?? null;
  const assertionGatePassed = gates.some(
    (gate) => gate.gate === "assertion-signature" && gate.pass,
  );
  if (
    assertionGatePassed &&
    assertionNotesForReport !== null &&
    assertionNotesForReport.varying.length > 0
  ) {
    notices.push(
      sanitizePublicText(
        varyingAssertionNotice(assertionNotesForReport.varying),
        { secretValues: secretValues(opts), maxLength: 240 },
      ),
    );
  }
  if (
    assertionGatePassed &&
    assertionNotesForReport !== null &&
    assertionNotesForReport.gained.length > 0
  ) {
    for (const notice of gainedAssertionNotices(
      assertionNotesForReport.gained,
    )) {
      notices.push(
        sanitizePublicText(notice, {
          secretValues: secretValues(opts),
          maxLength: 240,
        }),
      );
    }
  }

  const report: RunReport = {
    schema: "parallel-blitz/run@1",
    outcome,
    gates: publicGates,
    stopped,
    notices,
    assertions: assertionNotesForReport,
    stages: {
      codemod: deterministic.codemod.length,
      pattern: deterministic.pattern.length,
      stopped: stopped.length,
    },
    runtimes,
  };

  if (opts.publish.kind === "pr") {
    const testAndSetupFiles = new Set([
      ...plan.editable.tests,
      ...plan.editable.setup,
    ]);
    const testFiles = filesChanged.filter((file) =>
      testAndSetupFiles.has(file),
    ).length;
    const docMentions = await documentationJestMentions(root, testEnv);
    await publishPullRequest({
      repoRoot: gitRoot,
      token: opts.publish.token,
      repo: opts.publish.repo,
      report,
      evidence: {
        baselineTestCount: baseline.tests.size,
        vitestTestCount: vitest.tests.size,
        files: {
          codemod: deterministic.codemod,
          pattern: deterministic.pattern,
        },
        keptPackages: keptPackages
          .map((entry) => `${entry.name} ^${entry.version}`)
          .sort(),
        testCommand: packageManagerTestCommand(manager, plan),
        pretestSteps: pretest.executed,
        testFiles,
        jestConfigFile: evidenceJestConfigFile(
          plan,
          packageJsonBeforeMigration,
        ),
        removedPackages,
        deletedFiles: [...(plan.jestTransformFiles ?? [])].sort(),
        docMentions,
      },
      commitPaths: [
        ...filesChanged
          .filter((file) => editableFiles.has(file))
          .map((file) =>
            packageDir === null ? file : `${packageDir}/${file}`,
          ),
        ...changed.rootLockfile,
      ],
      exec,
      env: testEnv,
    });
  }

  await saveRunState(gitRoot, { baseCommit, packageDir, plan, baseline });
  return report;
}
