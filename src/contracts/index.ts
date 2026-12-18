export interface TestId {
  readonly file: string;
  readonly ancestors: readonly string[];
  readonly title: string;
  readonly ordinal: number;
}

export type TestKey = string & { readonly __testKeyBrand: "TestKey" };

export type TestStatus = "passed" | "failed" | "skipped" | "todo";

export interface TypeDiagnostic {
  readonly file: string | null;
  readonly code: number;
  readonly message: string;
  readonly line: number | null;
  readonly column: number | null;
}

export interface Baseline {
  readonly tests: ReadonlyMap<TestKey, TestStatus>;
  readonly tsDiagnostics: readonly TypeDiagnostic[];
  readonly runtimesMs: readonly number[];
  /** Tests whose result differed across the Jest runs; the gates leave them out. */
  readonly flaky?: readonly TestKey[];
  /** Set when no Jest run produced a usable report; the gates that need one are not checked. */
  readonly unavailable?: string;
  /** Set when the TypeScript diagnostics could not be captured before the migration. */
  readonly typecheckUnavailable?: string;
  /** What the baseline found that the report should mention (failing runs, flaky tests). */
  readonly notes?: readonly string[];
}

/**
 * Parsed from package.json's test script, or from the CI script named by an is-ci dispatch. Supported shape: optional cross-env, then VAR=value assignments, then jest or npx jest, then known flags. The env is applied to the baseline and candidate runs; jestArgs are the flags kept (each mapped to Vitest by Engine); coverage records whether the script asked for --coverage.
 */
export interface TestCommand {
  readonly env: Readonly<Record<string, string>>;
  readonly jestArgs: readonly string[];
  readonly coverage: boolean;
  /** Coverage reporters requested by the test script, in script order. They override the Jest config's coverageReporters and are not kept in the migrated script. */
  readonly coverageReporters?: readonly string[];
  /** The Jest script requested watch mode; the migrated script uses Vitest watch mode while verifier and baseline runs still run once. */
  readonly watch?: boolean;
  /** The Jest script used --forceExit. Vitest run mode exits after teardownTimeout, so the flag is dropped and reported as a notice. */
  readonly forceExit?: boolean;
  /** The repo-relative POSIX path given to `jest --config`, without a leading `./`. */
  readonly jestConfigFile?: string;
  /** CI runs the suite with --coverage outside the test script; plan the coverage provider and config, but do not add --coverage to the migrated script. */
  readonly ciCoverage?: boolean;
  /** NODE_OPTIONS the Jest baseline needs for ESM (only --experimental-vm-modules, optionally with --no-warnings). It is applied to Jest runs only, never to Vitest runs or the migrated script. */
  readonly jestNodeOptions?: string;
  /** Repo-relative POSIX path where jest-junit wrote its XML; the migrated script passes it to Vitest's junit reporter. */
  readonly junitOutputFile?: string;
  /** The npm script that holds the Jest command; absent means `test`. */
  readonly script?: string;
  /** A package-script build step the test script runs before Jest, kept verbatim before the migrated command. */
  readonly scriptHead?: string;
  /** A non-Jest command after the test script's single `&&`, preserved verbatim for the migrated script but never run by the Jest baseline or Vitest verifier. */
  readonly scriptTail?: string;
}

export interface JestDirectoryProjectMigration {
  readonly kind: "directory";
  readonly directory: string;
  readonly configPath: string;
  readonly vitestConfigPath: string;
}

export interface JestInlineProjectMigration {
  readonly kind: "inline";
  readonly index: number;
  readonly config: Readonly<Record<string, unknown>>;
}

export type JestProjectMigration =
  JestDirectoryProjectMigration | JestInlineProjectMigration;

export interface JestCoexistMigration {
  /** The package script that stays on Jest. */
  readonly secondaryScript: string;
  /** That script's exact original command. */
  readonly secondaryCommand: string;
  /** Repo-relative config used by the secondary script. */
  readonly secondaryConfig: string;
  /** Repo-relative primary Jest config kept for Jest consumers. */
  readonly primaryConfig: string;
}

export interface Plan {
  readonly testCommand: TestCommand;
  readonly editable: {
    readonly tests: readonly string[];
    readonly setup: readonly string[];
    readonly snapshots: readonly string[];
    readonly config: readonly string[];
    readonly meta: readonly string[];
  };
  /** Repo-relative files named only by the Jest config's `transform` map, which the migration deletes. */
  readonly jestTransformFiles?: readonly string[];
  /** Root-owned Jest projects in a workspace, when that is the migration shape. */
  readonly jestProjects?: readonly JestProjectMigration[];
  /** Vitest reporters translated from the Jest config's reporters key; absent means the generated config emits no reporters key. */
  readonly vitestReporters?: readonly string[];
  /** Jest config reporters dropped because they have no Vitest equivalent. */
  readonly reporterNotices?: readonly string[];
  /** Lowest Node major CI runs the tests on; Node 18 pins the Vitest/Vite major versions. */
  readonly minCiNodeMajor?: number;
  /** A Node version below 22.12 that CI runs or the repository states (engines.node, .nvmrc or .node-version), with where it was read; Vitest 5 needs Node ^22.12 || >=24, so the migration installs Vitest 4. */
  readonly nodeBelowVitest5?: string;
  /** Installed version of an undeclared @types/node that Jest provided and the migration will declare (see the runner's undeclared-package restore). */
  readonly keptTypesNodeVersion?: string;
  /** Repo-relative Jest config file whose object must be evaluated after dependencies are installed. */
  readonly computedJestConfig?: string;
  /** A disjoint secondary Jest suite stays on Jest while the primary suite moves to Vitest. */
  readonly jestCoexist?: JestCoexistMigration;
  /** Parts of the Jest config left out of the Vitest config because they have no exact translation. */
  readonly configGaps?: readonly JestConfigGapRow[];
}

export interface JestConfigGapRow {
  /** The Jest config file the setting is in (package.json for a "jest" field). */
  readonly file: string;
  readonly setting: string;
  readonly reason: string;
}

export type GateName =
  | "vitest-exit"
  | "per-test-parity"
  | "assertion-signature"
  | "scope"
  | "typecheck-ratchet"
  | "snapshots";

export interface GateResult {
  readonly gate: GateName;
  readonly pass: boolean;
  readonly detail: string;
}

export interface StageCounts {
  readonly codemod: number;
  readonly pattern: number;
  readonly stopped: number;
}

export interface RunReport {
  readonly schema: "parallel-blitz/run@1";
  readonly outcome: "green" | "draft" | "refused";
  readonly gates: readonly GateResult[];
  readonly stopped: readonly {
    readonly file: string;
    readonly reason: string;
  }[];
  readonly notices: readonly string[];
  readonly assertions: {
    readonly zero: readonly string[];
    readonly varying: readonly string[];
    readonly gained: readonly string[];
  } | null;
  readonly stages: StageCounts;
  readonly runtimes: {
    readonly jestMs: number;
    readonly vitestMs: number;
  };
}

export interface Roadblock {
  readonly id: string;
  readonly signature: {
    readonly pattern: string;
    readonly flags: string;
  };
  /** The reason reported when a file still fails and matches this roadblock, with `$1` interpolated from the match. */
  readonly stopReason?: string;
  /** When true, match the signature against the test source instead of the runner output. */
  readonly matchSource?: boolean;
  readonly rootCause: string;
  readonly fixTemplate: string;
  readonly fixture: string;
  readonly source: string;
}

export interface ExecRequest {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

export interface ExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface Exec {
  run(req: ExecRequest): Promise<ExecResult>;
}

export class Refusal extends Error {
  constructor(
    readonly reason: RefusalReason,
    readonly detail: string,
  ) {
    super(detail);
    this.name = "Refusal";
  }
}

export type RefusalReason =
  | "out-of-scope"
  | "unsupported-config"
  | "unsupported-test-script"
  | "dirty-worktree";

export interface RunEnv {
  readonly env: Readonly<Record<string, string>>;
}

export interface TransformContext {
  readonly filePath: string;
  readonly setupFiles: readonly string[];
  readonly snapshotFiles: readonly string[];
}

export type TransformResult =
  { readonly out: string } | { readonly blocked: string };
