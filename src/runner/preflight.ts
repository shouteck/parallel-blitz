import { access, readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";

import { parse } from "yaml";

import type { Exec } from "../contracts/index.js";
import { Refusal } from "../contracts/index.js";
import { migrationVitestRange } from "../engine/index.js";
import { gitArgs, gitEnv, scrubEnv } from "../security/index.js";

import { commandsFromText } from "./ci-commands.js";
import { insideRepo } from "./paths.js";
import { nodeRangeAccepts, nodeRangeFloor } from "./node-range.js";
import { readStatedNode, statedNodeProblem } from "./stated-node.js";
import { PARALLEL_BLITZ_VERSION } from "./version.js";

const ALLOWED_NODE_MAJOR = (major: number): boolean =>
  major === 18 || major === 20 || major === 22 || major >= 24;

export function assertRuntimeNode(): void {
  const major = Number((process.version.match(/^v(\d+)/) ?? [])[1] ?? "0");
  if (!(major === 20 || major === 22 || major >= 24)) {
    throw new Refusal(
      "out-of-scope",
      `parallel-blitz needs Node 20, 22 or 24+, this is ${process.version}`,
    );
  }
}

export async function assertRepositoryRoot(
  repoRoot: string,
  exec: Exec,
): Promise<void> {
  const result = await exec.run({
    argv: ["git", ...gitArgs(["rev-parse", "--show-toplevel"])],
    cwd: repoRoot,
    env: gitEnv(scrubEnv(process.env, "test")).env,
    timeoutMs: 10_000,
  });
  if (result.code !== 0) {
    throw new Refusal(
      "out-of-scope",
      "the target is not a readable git worktree",
    );
  }
  const topLevel = result.stdout.trim();
  if (topLevel === "") {
    throw new Refusal(
      "out-of-scope",
      "the target is not a readable git worktree",
    );
  }
  const [realRoot, realTop] = await Promise.all([
    realpath(repoRoot),
    realpath(topLevel),
  ]);
  const normalize = (value: string): string =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (normalize(realRoot) !== normalize(realTop)) {
    throw new Refusal(
      "out-of-scope",
      `run it from the repository root: ${realTop}`,
    );
  }
}

export async function assertCleanWorktree(
  repoRoot: string,
  exec: Exec,
): Promise<void> {
  const result = await exec.run({
    argv: ["git", ...gitArgs(["status", "--porcelain=v1"])],
    cwd: repoRoot,
    env: gitEnv(scrubEnv(process.env, "test")).env,
    timeoutMs: 10_000,
  });
  if (result.code !== 0) {
    throw new Refusal(
      "out-of-scope",
      "the target is not a readable git worktree",
    );
  }
  const rows = result.stdout.split(/\r?\n/).filter((line) => line !== "");
  const ownTarball = `parallel-blitz-${PARALLEL_BLITZ_VERSION}.tgz`;
  const dirty = rows
    .filter(
      (row) => !(row.startsWith("?? ") && row.slice(3).trim() === ownTarball),
    )
    .map((row) => row.slice(3).trim());
  if (dirty.length > 0) {
    throw new Refusal(
      "dirty-worktree",
      `the target git worktree has uncommitted or untracked changes: ${dirty
        .slice(0, 3)
        .join(", ")}`,
    );
  }
}

export async function assertNodeModulesUntracked(
  repoRoot: string,
  exec: Exec,
): Promise<void> {
  const result = await exec.run({
    argv: ["git", ...gitArgs(["ls-files", "--", "node_modules"])],
    cwd: repoRoot,
    env: gitEnv(scrubEnv(process.env, "test")).env,
    timeoutMs: 10_000,
  });
  if (result.code !== 0) {
    throw new Refusal(
      "out-of-scope",
      "the target is not a readable git worktree",
    );
  }
  if (result.stdout.trim() !== "") {
    throw new Refusal(
      "out-of-scope",
      "Halted: node_modules is tracked by git, so it can't be reinstalled cleanly.",
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizedKey(key: string): string {
  return key.toLowerCase().replaceAll("_", "-");
}

function scalarStrings(value: unknown): string[] {
  if (typeof value === "string" || typeof value === "number") {
    return [String(value)];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => scalarStrings(entry));
  }
  return [];
}

interface NodeFacts {
  specs: string[];
  versionFiles: string[];
}

function emptyNodeFacts(): NodeFacts {
  return { specs: [], versionFiles: [] };
}

function isSetupNodeStep(step: Record<string, unknown>): boolean {
  const uses = step.uses;
  return (
    typeof uses === "string" && /^actions\/setup-node(?:@|$)/i.test(uses.trim())
  );
}

function matrixReference(text: string): string | null {
  const match =
    /^\$\{\{\s*matrix(?:\.([A-Za-z0-9_-]+)|\[\s*['"]([^'"]+)['"]\s*\])\s*\}\}$/.exec(
      text.trim(),
    );
  return match?.[1] ?? match?.[2] ?? null;
}

function matrixValues(job: Record<string, unknown>, name: string): string[] {
  const strategy = isRecord(job.strategy) ? job.strategy : null;
  const matrix =
    strategy !== null && isRecord(strategy.matrix) ? strategy.matrix : null;
  if (matrix === null) return [];
  const values = Object.hasOwn(matrix, name) ? scalarStrings(matrix[name]) : [];
  if (Array.isArray(matrix.include)) {
    for (const entry of matrix.include) {
      if (isRecord(entry) && Object.hasOwn(entry, name)) {
        values.push(...scalarStrings(entry[name]));
      }
    }
  }
  return values;
}

function envReference(text: string): string | null {
  const match =
    /^\$\{\{\s*env(?:\.([A-Za-z0-9_-]+)|\[\s*['"]([^'"]+)['"]\s*\])\s*\}\}$/.exec(
      text.trim(),
    );
  return match?.[1] ?? match?.[2] ?? null;
}

// Every level that defines the variable counts, so an override can only add
// versions to check, never hide one.
function envValues(
  scopes: readonly Record<string, unknown>[],
  name: string,
): string[] {
  const values: string[] = [];
  for (const scope of scopes) {
    const env = isRecord(scope.env) ? scope.env : null;
    if (env !== null && Object.hasOwn(env, name)) {
      values.push(...scalarStrings(env[name]));
    }
  }
  return values;
}

// Matrix keys named node or node-version are counted for every job that runs
// tests, whether setup-node, nvm, volta or a custom action consumes them.
function matrixNodeSpecs(job: Record<string, unknown>): string[] {
  const strategy = isRecord(job.strategy) ? job.strategy : null;
  const matrix =
    strategy !== null && isRecord(strategy.matrix) ? strategy.matrix : null;
  if (matrix === null) return [];
  const specs: string[] = [];
  const entries: unknown[] = [
    matrix,
    ...(Array.isArray(matrix.include) ? (matrix.include as unknown[]) : []),
  ];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    for (const [key, child] of Object.entries(entry)) {
      const normalized = normalizedKey(key);
      if (normalized === "node" || normalized === "node-version") {
        specs.push(...scalarStrings(child));
      }
    }
  }
  return specs;
}

function ownCheckoutPath(step: Record<string, unknown>): string | null {
  const uses = step.uses;
  if (
    typeof uses !== "string" ||
    !/^actions\/checkout(?:@|$)/i.test(uses.trim())
  )
    return null;
  const stepWith = isRecord(step.with) ? step.with : null;
  if (stepWith === null) return null;
  const repository = stepWith.repository;
  if (repository !== undefined && repository !== "${{ github.repository }}")
    return null;
  const pathValue = stepWith.path;
  if (typeof pathValue !== "string") return null;
  const checkoutPath = pathValue.trim().replace(/^\/+|\/+$/g, "");
  return checkoutPath === "" ? null : checkoutPath;
}

function resolveCheckoutVersionFile(
  versionFile: string,
  checkoutPaths: readonly string[],
): string {
  for (const checkoutPath of checkoutPaths) {
    const prefix = `${checkoutPath}/`;
    if (versionFile.startsWith(prefix)) return versionFile.slice(prefix.length);
  }
  return versionFile;
}

function stepOutputReferenceId(spec: string): string | null {
  const match =
    /^\$\{\{\s*steps\.([A-Za-z0-9_-]+)\.outputs\.[A-Za-z0-9_-]+\s*\}\}$/.exec(
      spec,
    );
  return match?.[1] ?? null;
}

function versionFileReadByCommand(run: string): string | null {
  const mentions = [...run.matchAll(/(?:\.nvmrc|\.node-version)\b/g)];
  if (mentions.length !== 1) return null;
  const match = /\bcat\s+(\.nvmrc|\.node-version)\b/.exec(run);
  return match?.[1] ?? null;
}

function resolveStepOutputVersionFiles(
  facts: NodeFacts,
  previousSteps: readonly unknown[],
): void {
  const remaining: string[] = [];
  const versionFiles: string[] = [];
  for (const spec of facts.specs) {
    const id = stepOutputReferenceId(spec);
    let versionFile: string | null = null;
    if (id !== null) {
      for (const stepValue of previousSteps) {
        if (!isRecord(stepValue) || stepValue.id !== id) continue;
        if (typeof stepValue.run === "string") {
          versionFile = versionFileReadByCommand(stepValue.run);
        }
        break;
      }
    }
    if (versionFile === null) remaining.push(spec);
    else versionFiles.push(versionFile);
  }
  facts.specs = remaining;
  facts.versionFiles.push(...versionFiles);
}

function setupNodeFacts(
  step: Record<string, unknown>,
  job: Record<string, unknown>,
  document: Record<string, unknown>,
): NodeFacts {
  const facts = emptyNodeFacts();
  const stepWith = isRecord(step.with) ? step.with : null;
  if (stepWith === null) return facts;
  for (const [key, child] of Object.entries(stepWith)) {
    const normalized = normalizedKey(key);
    if (normalized === "node-version") {
      for (const raw of scalarStrings(child)) {
        const matrixName = matrixReference(raw);
        const envName = envReference(raw);
        const resolved =
          matrixName !== null
            ? matrixValues(job, matrixName)
            : envName !== null
              ? envValues([step, job, document], envName)
              : [];
        facts.specs.push(...resolved, raw);
      }
    } else if (normalized === "node-version-file") {
      facts.versionFiles.push(...scalarStrings(child));
    }
  }
  return facts;
}

const INSTALL_VALUE_FLAGS = new Set([
  "--prefix",
  "-C",
  "--cwd",
  "--dir",
  "--workspace",
  "-w",
  "--filter",
  "-F",
  "--registry",
  "--loglevel",
  "--userconfig",
  "--globalconfig",
]);

function meaningfulWords(tokens: string[]): string[] {
  const first = tokens.findIndex(
    (token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token),
  );
  return first < 0 ? [] : tokens.slice(first);
}

function firstCommandWordIndex(words: string[], start: number): number {
  let index = start;
  while ((words[index] ?? "").startsWith("-")) {
    const token = words[index] ?? "";
    if (token === "--") return index + 1;
    index += INSTALL_VALUE_FLAGS.has(token) ? 2 : 1;
  }
  return index;
}

function installCommand(tokens: string[]): boolean {
  const words = meaningfulWords(tokens);
  const manager = words[0];
  if (manager !== "npm" && manager !== "pnpm" && manager !== "yarn") {
    return false;
  }
  const command = words[firstCommandWordIndex(words, 1)];
  if (manager === "npm") return command === "ci" || command === "install";
  if (manager === "pnpm") return command === "install";
  return command === undefined || command === "install";
}

function relativeNodeScript(token: string): string | null {
  const normalized = token.replaceAll("\\", "/");
  if (
    normalized === "" ||
    normalized.includes("$") ||
    normalized.includes("`") ||
    normalized.startsWith("/") ||
    normalized.startsWith("~") ||
    /^[A-Za-z]:\//.test(normalized) ||
    !/\.(?:js|cjs|mjs)$/.test(normalized)
  ) {
    return null;
  }
  return normalized;
}

function nodeScript(tokens: string[]): string | null {
  if (tokens.length !== 2 || tokens[0] !== "node") return null;
  return relativeNodeScript(tokens[1] ?? "");
}

function normalizedWorkingDirectory(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") return null;
  const normalized = value.replaceAll("\\", "/").trim();
  if (normalized === "" || normalized === "." || normalized === "./") return "";
  if (/^\$\{\{\s*github\.workspace\s*\}\}$/.test(normalized)) return "";
  if (
    normalized.includes("$") ||
    normalized.includes("`") ||
    normalized.startsWith("/") ||
    normalized.startsWith("~") ||
    /^[A-Za-z]:\//.test(normalized)
  ) {
    return null;
  }
  return normalized.replace(/\/+$/, "");
}

function runDefaultsWorkingDirectory(value: Record<string, unknown>): unknown {
  const defaults = isRecord(value.defaults) ? value.defaults : null;
  const run = defaults !== null && isRecord(defaults.run) ? defaults.run : null;
  return run?.["working-directory"];
}

function stepWorkingDirectory(
  document: Record<string, unknown>,
  job: Record<string, unknown>,
  step: Record<string, unknown>,
): string | null {
  let current = "";
  for (const value of [
    runDefaultsWorkingDirectory(document),
    runDefaultsWorkingDirectory(job),
    step["working-directory"],
  ]) {
    const normalized = normalizedWorkingDirectory(value);
    if (normalized === undefined) continue;
    if (normalized === null) return null;
    current = normalized;
  }
  return current;
}

const NODE_SCRIPT_BANNED_TOKENS = [
  "jest",
  "vitest",
  "child_process",
  "npm",
  "spawn",
  "exec(",
];

async function testFreeNodeScript(
  repoRoot: string,
  workingDirectory: string,
  script: string,
): Promise<boolean> {
  let file: string;
  try {
    file = insideRepo(repoRoot, join(workingDirectory, script));
  } catch {
    return false;
  }
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return false;
  }
  return !NODE_SCRIPT_BANNED_TOKENS.some((token) => text.includes(token));
}

async function runStepIsTestFree(
  repoRoot: string,
  document: Record<string, unknown>,
  job: Record<string, unknown>,
  step: Record<string, unknown>,
): Promise<boolean> {
  if (typeof step.run !== "string") return false;
  const commands = commandsFromText(step.run);
  if (commands.length === 0) return false;
  const workingDirectory = stepWorkingDirectory(document, job, step);
  for (const command of commands) {
    if (command.substitutions.length > 0) return false;
    if (installCommand(command.tokens)) continue;
    const script = nodeScript(command.tokens);
    if (
      script !== null &&
      workingDirectory !== null &&
      (await testFreeNodeScript(repoRoot, workingDirectory, script))
    ) {
      continue;
    }
    return false;
  }
  return true;
}

// Any other action, including local composite actions, may run the tests.
const TEST_FREE_ACTIONS = new Set([
  "actions/checkout",
  "actions/cache",
  "actions/upload-artifact",
  "actions/download-artifact",
  "pnpm/action-setup",
]);

function testFreeAction(uses: string): boolean {
  const name = uses.trim().split("@")[0]?.toLowerCase() ?? "";
  return TEST_FREE_ACTIONS.has(name);
}

async function stepIsTestFree(
  repoRoot: string,
  document: Record<string, unknown>,
  job: Record<string, unknown>,
  step: Record<string, unknown>,
): Promise<boolean> {
  if (step.uses !== undefined) {
    return typeof step.uses === "string" && testFreeAction(step.uses);
  }
  if (!("run" in step)) return false;
  return runStepIsTestFree(repoRoot, document, job, step);
}

async function collectScopedNodeFacts(
  repoRoot: string,
  document: unknown,
  collected: NodeFacts,
): Promise<void> {
  if (!isRecord(document) || !isRecord(document.jobs)) return;
  for (const jobValue of Object.values(document.jobs)) {
    if (!isRecord(jobValue)) continue;
    if (jobValue.uses !== undefined) {
      // A reusable workflow runs its own steps; count every Node input it gets.
      collected.specs.push(...matrixNodeSpecs(jobValue));
      if (isRecord(jobValue.with)) {
        for (const [key, child] of Object.entries(jobValue.with)) {
          const normalized = normalizedKey(key);
          if (normalized === "node" || normalized === "node-version") {
            collected.specs.push(...scalarStrings(child));
          } else if (normalized === "node-version-file") {
            collected.versionFiles.push(...scalarStrings(child));
          }
        }
      }
      continue;
    }
    const steps = Array.isArray(jobValue.steps) ? jobValue.steps : [];
    let active = emptyNodeFacts();
    const job = { runsTests: false };
    const countActive = (): void => {
      job.runsTests = true;
      collected.specs.push(...active.specs);
      collected.versionFiles.push(...active.versionFiles);
      active = emptyNodeFacts();
    };
    const checkoutPaths: string[] = [];
    for (const [stepIndex, stepValue] of steps.entries()) {
      if (isRecord(stepValue)) {
        const checkoutPath = ownCheckoutPath(stepValue);
        if (checkoutPath !== null && !checkoutPaths.includes(checkoutPath)) {
          checkoutPaths.push(checkoutPath);
          checkoutPaths.sort((left, right) => right.length - left.length);
        }
      }
      if (isRecord(stepValue) && isSetupNodeStep(stepValue)) {
        active = setupNodeFacts(stepValue, jobValue, document);
        resolveStepOutputVersionFiles(active, steps.slice(0, stepIndex));
        active.versionFiles = active.versionFiles.map((versionFile) =>
          resolveCheckoutVersionFile(versionFile, checkoutPaths),
        );
        continue;
      }
      const testFree =
        isRecord(stepValue) &&
        (await stepIsTestFree(repoRoot, document, jobValue, stepValue));
      if (!testFree) countActive();
    }
    if (job.runsTests) collected.specs.push(...matrixNodeSpecs(jobValue));
  }
}

type SpecKind =
  | { readonly kind: "version"; readonly major: number; readonly text: string }
  | { readonly kind: "floating"; readonly text: string }
  | { readonly kind: "indirect"; readonly text: string }
  | { readonly kind: "invalid"; readonly text: string };

function classifySpec(raw: string): SpecKind {
  const text = raw.trim();
  if (text === "") return { kind: "invalid", text: raw };
  if (text.includes("${{")) return { kind: "indirect", text };
  if (/^(?:lts\/\*|latest|current|node)$/i.test(text)) {
    return { kind: "floating", text };
  }
  if (/^(?:lts|latest|current|node)\b/i.test(text)) {
    return { kind: "invalid", text };
  }

  if (text.includes("||")) return { kind: "invalid", text };

  const match =
    /^(?:[~^=v ]*)?(\d+)(?:\.(?:\d+|x|\*))?(?:\.(?:\d+|x|\*))?$/i.exec(text);
  if (match === null) return { kind: "invalid", text };
  const major = Number(match[1]);
  if (!Number.isSafeInteger(major)) return { kind: "invalid", text };
  return { kind: "version", major, text };
}

async function workflowFiles(repoRoot: string): Promise<string[]> {
  const dir = join(repoRoot, ".github", "workflows");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .map((name) => join(dir, name))
    .sort();
}

export async function assertCiNodeVersionsInScope(
  repoRoot: string,
  version: string = process.versions.node,
): Promise<{
  notice: string | null;
  lowestConcreteMajor: number | null;
  concreteSpecs: string[];
}> {
  const validateStatedNode = async (): Promise<void> => {
    const problem = statedNodeProblem(await readStatedNode(repoRoot), version);
    if (problem !== null) {
      throw new Refusal("out-of-scope", problem);
    }
  };

  const files = await workflowFiles(repoRoot);
  if (files.length === 0) {
    await validateStatedNode();
    return {
      notice:
        "Notice: No GitHub Actions workflows found. Skipped automated CI flag verification. Please manually check your CI configuration for any Jest-specific flags.",
      lowestConcreteMajor: null,
      concreteSpecs: [],
    };
  }

  const collected = { specs: [] as string[], versionFiles: [] as string[] };
  for (const file of files) {
    const source = await readFile(file, "utf8");
    let document: unknown;
    try {
      document = parse(source);
    } catch (error) {
      throw new Refusal(
        "out-of-scope",
        `CI workflow ${file} is not parseable YAML: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    await collectScopedNodeFacts(repoRoot, document, collected);
  }

  for (const versionFile of collected.versionFiles) {
    try {
      const content = await readFile(join(repoRoot, versionFile), "utf8");
      const first = content.split(/\r?\n/, 1)[0]?.trim() ?? "";
      if (first !== "") collected.specs.push(first);
    } catch {
      collected.specs.push(`unreadable:${versionFile}`);
    }
  }

  const classified = collected.specs.map(classifySpec);
  const concrete = classified.filter(
    (fact): fact is Extract<SpecKind, { kind: "version" }> =>
      fact.kind === "version",
  );
  const floating = classified.filter((fact) => fact.kind === "floating");
  const invalid = classified.filter((fact) => fact.kind === "invalid");
  const indirect = classified.filter((fact) => fact.kind === "indirect");

  if (classified.length === 0) {
    await validateStatedNode();
    return {
      notice:
        "Notice: No GitHub Actions workflow sets a Node version. Please manually check your CI configuration for any Jest-specific flags.",
      lowestConcreteMajor: null,
      concreteSpecs: [],
    };
  }
  if (invalid.length > 0) {
    throw new Refusal(
      "out-of-scope",
      `CI workflows use unpinned or unsupported Node version expressions: ${invalid
        .map((fact) => fact.text)
        .join(", ")}`,
    );
  }
  if (concrete.length + floating.length === 0) {
    const why =
      indirect.length > 0
        ? "only indirect matrix expressions"
        : "no Node versions";
    throw new Refusal(
      "out-of-scope",
      `CI workflows contain ${why}, so parallel-blitz cannot prove the Node range`,
    );
  }

  const outside = concrete.filter((fact) => !ALLOWED_NODE_MAJOR(fact.major));
  if (outside.length > 0) {
    throw new Refusal(
      "out-of-scope",
      `CI workflows test Node versions outside ^18 || ^20 || ^22 || >=24: ${outside
        .map((fact) => fact.text)
        .join(", ")}`,
    );
  }
  return {
    notice: null,
    lowestConcreteMajor:
      concrete.length === 0
        ? null
        : Math.min(...concrete.map((fact) => fact.major)),
    concreteSpecs: concrete.map((fact) => fact.text),
  };
}

// Vitest 5 needs Node ^22.12.0 || ^24.0.0 || >=26.0.0. A bare "22" or "22.x"
// counts as 22.12 or newer; only an explicit 22 minor below 12 holds it back.
function nodeFloorBelowVitest5(text: string): boolean {
  const floor = nodeRangeFloor(text);
  if (floor === null || floor.major === null) return false;
  if (floor.major < 22) return true;
  return floor.major === 22 && floor.minor !== null && floor.minor < 12;
}

/**
 * The first Node version below 22.12 among the CI node-version entries and
 * the version the repository states (engines.node, .nvmrc or .node-version),
 * with where it was read; null when none is. The Node running parallel-blitz
 * is not a source: the migration's output depends only on the repository.
 */
export async function nodeBelowVitest5(
  repoRoot: string,
  ciSpecs: readonly string[],
): Promise<string | null> {
  for (const spec of ciSpecs) {
    if (nodeFloorBelowVitest5(spec)) return `CI node-version ${spec}`;
  }
  const stated = await readStatedNode(repoRoot);
  if (stated !== null && nodeFloorBelowVitest5(stated.text)) {
    return `${stated.source} ${stated.text}`;
  }
  return null;
}

// engines.node of vitest@5.1.2.
const VITEST5_NODE_RANGE = "^22.12.0 || ^24.0.0 || >=26.0.0";

/**
 * Stops when the Vitest this migration installs needs a newer Node than the
 * one running parallel-blitz, which installs it and runs the suite.
 */
export function assertRuntimeNodeForVitest(
  root: string,
  node: {
    readonly minCiNodeMajor?: number;
    readonly nodeBelowVitest5?: string;
  },
  version: string = process.versions.node,
): void {
  const vitest = migrationVitestRange(root, node);
  if (vitest.major === null || vitest.major < 5) return;
  if (nodeRangeAccepts(VITEST5_NODE_RANGE, version) !== false) return;
  const installed = vitest.resolvedRange.replace(/^[\^~=v]+/, "");
  throw new Refusal(
    "out-of-scope",
    `This project gets Vitest ${installed}, which needs Node ${VITEST5_NODE_RANGE}; you are running Node ${version}.`,
  );
}

function dependencyDeclared(manifest: unknown, name: string): boolean {
  if (typeof manifest !== "object" || manifest === null) return false;
  const record = manifest as Record<string, unknown>;
  return ["dependencies", "devDependencies", "optionalDependencies"].some(
    (field) => {
      const deps = record[field];
      return (
        typeof deps === "object" && deps !== null && Object.hasOwn(deps, name)
      );
    },
  );
}

/**
 * Validates the package directory being migrated and returns it as a normalized POSIX path
 * relative to the repository root. The package must be a member of the root
 * pnpm workspace and own its Jest setup; the root must not declare Jest (a
 * root-owned Jest setup is migrated from the root instead).
 */
export async function assertWorkspacePackage(
  repoRoot: string,
  packageDir: string,
  workspacePackageDirs: readonly string[],
): Promise<string> {
  const normalized = packageDir
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");
  if (
    normalized === "" ||
    normalized === "." ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").some((part) => part === ".." || part === "")
  ) {
    throw new Refusal(
      "out-of-scope",
      `${packageDir} is not a package directory inside the repository`,
    );
  }
  let rootManifestText: string;
  try {
    rootManifestText = await readFile(join(repoRoot, "package.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Refusal(
      "out-of-scope",
      `${normalized} is not in a workspace: the repository root has no package.json. Migrating a project in a subfolder needs a pnpm, npm or Yarn v1 workspace at the repository root`,
    );
  }
  const rootManifest = JSON.parse(rootManifestText) as unknown;
  let workspaceText: string | null = null;
  try {
    workspaceText = await readFile(
      join(repoRoot, "pnpm-workspace.yaml"),
      "utf8",
    );
  } catch {
    workspaceText = null;
  }
  if (workspaceText !== null) {
    if (workspaceText.trim() === "") {
      throw new Refusal("out-of-scope", "pnpm-workspace.yaml is empty");
    }
  } else {
    const exists = async (file: string): Promise<boolean> => {
      try {
        await access(join(repoRoot, file));
        return true;
      } catch {
        return false;
      }
    };
    const manifest =
      typeof rootManifest === "object" && rootManifest !== null
        ? (rootManifest as Record<string, unknown>)
        : {};
    const workspaces = manifest.workspaces;
    const workspaceGlobs = Array.isArray(workspaces)
      ? workspaces
      : typeof workspaces === "object" && workspaces !== null
        ? (workspaces as Record<string, unknown>).packages
        : null;
    const hasWorkspaceField =
      Array.isArray(workspaceGlobs) && workspaceGlobs.length > 0;
    const packageManager = manifest.packageManager;
    const yarnRc =
      (await exists(".yarnrc.yml")) || (await exists(".yarnrc.yaml"));
    const yarnMajorMatch =
      typeof packageManager === "string"
        ? /^yarn@(\d+)/.exec(packageManager)
        : null;
    if (yarnRc || (yarnMajorMatch !== null && Number(yarnMajorMatch[1]) >= 2)) {
      throw new Refusal(
        "out-of-scope",
        "packages of Yarn Berry workspaces are not supported yet; run it at the repository root if Jest is set up there",
      );
    }
    const hasPackageLock = await exists("package-lock.json");
    const hasYarnLock = await exists("yarn.lock");
    const npmWorkspace = hasPackageLock && !hasYarnLock;
    const yarnClassicWorkspace =
      !hasPackageLock &&
      hasYarnLock &&
      (packageManager === undefined ||
        (typeof packageManager === "string" &&
          /^yarn@1\./.test(packageManager)));
    if (!(hasWorkspaceField && (npmWorkspace || yarnClassicWorkspace))) {
      throw new Refusal(
        "out-of-scope",
        "migrating a single package needs a pnpm, npm or Yarn v1 workspace at the repository root",
      );
    }
  }
  if (!workspacePackageDirs.includes(normalized)) {
    throw new Refusal(
      "out-of-scope",
      `${normalized} is not a package of the workspace`,
    );
  }
  if (dependencyDeclared(rootManifest, "jest")) {
    throw new Refusal(
      "out-of-scope",
      "Jest is set up at the repository root; run parallel-blitz at the root instead",
    );
  }
  return normalized;
}
