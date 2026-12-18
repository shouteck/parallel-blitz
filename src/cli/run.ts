import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

import type { RunReport } from "../contracts/index.js";
import { Refusal } from "../contracts/index.js";
import {
  assertRuntimeNode,
  inferRepository,
  migrate,
  PARALLEL_BLITZ_VERSION,
  runVerify,
  safeTitle,
  sanitizePublicError,
} from "../runner/index.js";

interface CliIo {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

interface ParsedArgs {
  readonly command: "run" | "verify";
  readonly dir: string | null;
  readonly json: boolean;
  readonly pr: boolean;
  readonly rules: string | null;
}

class CliUsageError extends Error {}

function usage(): string {
  return `Usage: parallel-blitz [dir] [options]
       parallel-blitz verify [dir]

Migrates the Jest tests in a project to Vitest and checks the result with six
gates. Run it in a clean git checkout; the change is left in your working tree.

Commands:
  (none)          migrate the project in dir and check the result
  verify          check the result again after you fix something

Arguments:
  dir             the project folder (default: the current folder);
                  in a monorepo, one package, such as packages/core

Options:
  --pr            commit to a new branch and open a pull request
                  (uses GITHUB_TOKEN, or your gh login)
  --rules <file>  also apply a community rule pack (the run is marked
                  uncertified)
  --json          print the full report as JSON
  -h, --help      show this help
  -v, --version   print the version

Examples:
  npx github:shouteck/parallel-blitz
      migrate the project in the current folder
  npx github:shouteck/parallel-blitz packages/core --pr
      migrate one monorepo package and open a pull request
  npx github:shouteck/parallel-blitz verify
      check the result again after your fixes
`;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  let index = 0;
  let command: "run" | "verify" = "run";
  if (args[0] === "run") index = 1;
  else if (args[0] === "verify") {
    command = "verify";
    index = 1;
  }
  let dir: string | null = null;
  let json = false;
  let pr = false;
  let rules: string | null = null;
  for (; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--json") json = true;
    else if (arg === "--pr") pr = true;
    else if (arg === "--rules" || arg.startsWith("--rules=")) {
      const value =
        arg === "--rules" ? args[index + 1] : arg.slice("--rules=".length);
      if (value === undefined || value === "" || value.startsWith("-"))
        throw new CliUsageError("error: --rules needs a file\n");
      if (rules !== null)
        throw new CliUsageError("error: --rules given twice\n");
      if (arg === "--rules") index += 1;
      rules = value;
    } else if (!arg.startsWith("-") && dir === null) dir = arg;
    else
      throw new CliUsageError(
        `error: unknown argument ${arg}\nRun parallel-blitz --help for the options.\n`,
      );
  }
  if (command === "verify" && (pr || rules !== null))
    throw new CliUsageError("error: verify takes only [dir] and --json\n");
  return { command, dir, json, pr, rules };
}

/**
 * The repository root and, when dir is inside it, the package to migrate.
 * Outside a git repository the directory itself is passed on, and the run
 * refuses with the reason.
 */
function locate(
  cwd: string,
  dir: string | null,
): {
  readonly repoRoot: string;
  readonly packageDir: string | null;
} {
  const target = realpathSync.native(resolve(cwd, dir ?? "."));
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: target,
    encoding: "utf8",
  });
  if (top.status !== 0) return { repoRoot: target, packageDir: null };
  const repoRoot = realpathSync.native(top.stdout.trim());
  const packageDir = relative(repoRoot, target).split(sep).join("/");
  return { repoRoot, packageDir: packageDir === "" ? null : packageDir };
}

function refusedReport(): RunReport {
  return {
    schema: "parallel-blitz/run@1",
    outcome: "refused",
    gates: [],
    stopped: [],
    notices: [],
    assertions: null,
    stages: { codemod: 0, pattern: 0, stopped: 0 },
    runtimes: { jestMs: 0, vitestMs: 0 },
  };
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export function writeReport(
  io: CliIo,
  report: RunReport,
  json: boolean,
  command: "run" | "verify" = "run",
): void {
  if (json) {
    io.stdout(`${JSON.stringify(report)}\n`);
    return;
  }
  const out = (line = ""): void => {
    io.stdout(`${line}\n`);
  };
  const files = report.stopped.filter(
    (row) => !row.reason.startsWith("Halted: "),
  );
  const halts = report.stopped.filter((row) =>
    row.reason.startsWith("Halted: "),
  );
  const attention =
    report.stopped.length === 0
      ? ""
      : `, ${String(report.stopped.length)} ${report.stopped.length === 1 ? "item needs" : "items need"} attention`;
  out(`Parallel Blitz: ${report.outcome}${attention}`);
  if (report.outcome === "refused") return;
  if (command === "run")
    out(
      `  ${String(report.stages.codemod)} files converted${report.stages.pattern > 0 ? ` (${String(report.stages.pattern)} with pattern rewrites)` : ""}`,
    );
  const passed = report.gates.filter((gate) => gate.pass).length;
  out(`  Gates: ${String(passed)} of ${String(report.gates.length)} pass`);
  for (const gate of report.gates)
    if (!gate.pass) out(`    x ${gate.gate}: ${gate.detail}`);
  if (report.runtimes.jestMs > 0 && report.runtimes.vitestMs > 0)
    out(
      `  Runtime: Jest ${seconds(report.runtimes.jestMs)} -> Vitest ${seconds(report.runtimes.vitestMs)} (median)`,
    );
  if (files.length > 0) {
    out();
    out("Files that need you:");
    for (const row of files) out(`  ${row.file}: ${row.reason}`);
  }
  for (const row of halts) {
    out();
    out(row.reason);
  }
  const assertionLines = (heading: string, tests: readonly string[]): void => {
    if (tests.length === 0) return;
    out();
    out(`${heading}:`);
    for (const test of tests) {
      const title = safeTitle(test);
      out(title.startsWith("::") ? `  - ${title}` : `  ${title}`);
    }
  };
  assertionLines(
    "Zero-assertion tests (parity verified)",
    report.assertions?.zero ?? [],
  );
  assertionLines(
    "Assertion count varies in Jest",
    report.assertions?.varying ?? [],
  );
  if (report.notices.length > 0) {
    out();
    for (const notice of report.notices) out(`note: ${notice}`);
  }
  out();
  if (report.outcome === "green")
    out(
      command === "run"
        ? "Next: review the change with `git diff`, then commit it (or rerun with --pr)."
        : "Next: commit the change.",
    );
  else
    out(
      "Next: fix the items above (failing files start with a TODO(parallel-blitz) comment), then run `parallel-blitz verify`.",
    );
}

function exitForOutcome(report: RunReport): number {
  if (report.outcome === "green") return 0;
  if (report.outcome === "draft") return 2;
  return 3;
}

/** GITHUB_TOKEN, or the token of the local gh login. */
function githubToken(env: NodeJS.ProcessEnv): string {
  const fromEnv = (env["GITHUB_TOKEN"] ?? env["GH_TOKEN"] ?? "").trim();
  if (fromEnv !== "") return fromEnv;
  // Inside the GitHub Action only the workflow's token is used.
  if (env["PARALLEL_BLITZ_EMBEDDED"] === "1") return "";
  const gh = spawnSync("gh", ["auth", "token"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  return gh.status === 0 ? gh.stdout.trim() : "";
}

export async function runCli(
  argv: readonly string[] = process.argv,
  io: CliIo = {
    cwd: realpathSync.native(process.cwd()),
    env: process.env,
    stdout: (text) => {
      process.stdout.write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
  },
): Promise<number> {
  try {
    assertRuntimeNode();
  } catch (error) {
    if (error instanceof Refusal) {
      io.stderr(`refused [${error.reason}]: ${error.detail}\n`);
      return 3;
    }
    throw error;
  }

  const args = argv.slice(2);
  const first = args[0];
  if (first === "--help" || first === "-h" || first === "help") {
    io.stdout(usage());
    return 0;
  }
  if (first === "--version" || first === "-v") {
    io.stdout(`${PARALLEL_BLITZ_VERSION}\n`);
    return 0;
  }

  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(args);
  } catch (error) {
    if (error instanceof CliUsageError) {
      io.stderr(error.message);
      return 4;
    }
    throw error;
  }

  let secrets: string[] = [];
  try {
    const { repoRoot, packageDir } = locate(io.cwd, parsed.dir);
    if (parsed.command === "verify") {
      const report = await runVerify({ repoRoot });
      writeReport(io, report, parsed.json, "verify");
      return exitForOutcome(report);
    }

    let publish:
      { kind: "none" } | { kind: "pr"; token: string; repo: string } = {
      kind: "none",
    };
    if (parsed.pr) {
      const token = githubToken(io.env);
      if (token === "") {
        io.stderr(
          "error: --pr needs GITHUB_TOKEN or a gh login (run `gh auth login`)\n",
        );
        return 4;
      }
      const repo = await inferRepository(repoRoot, io.env);
      if (repo === null) {
        io.stderr(
          "error: could not infer owner/repo from GITHUB_REPOSITORY or origin\n",
        );
        return 4;
      }
      publish = { kind: "pr", token, repo };
      secrets = [token];
    }

    // The workflow token of a GitHub Action cannot push workflow changes, so
    // the action leaves workflows alone unless it is told otherwise.
    const editWorkflows =
      io.env["PARALLEL_BLITZ_EMBEDDED"] !== "1" ||
      io.env["PARALLEL_BLITZ_EDIT_WORKFLOWS"] === "true";
    const report = await migrate({
      repoRoot,
      publish,
      allowCiWorkflowMutations: editWorkflows,
      allowLintConfigMutations: true,
      keepFailingFiles: true,
      runPretestBuild: true,
      ...(packageDir === null ? {} : { packageDir }),
      ...(parsed.rules === null
        ? {}
        : { communityRules: resolve(io.cwd, parsed.rules) }),
    });
    writeReport(io, report, parsed.json);
    return exitForOutcome(report);
  } catch (error) {
    if (error instanceof Refusal) {
      io.stderr(
        `refused [${error.reason}]: ${sanitizePublicError(error.detail, secrets)}\n`,
      );
      writeReport(io, refusedReport(), parsed.json);
      return 3;
    }
    io.stderr(
      `error: ${sanitizePublicError(error instanceof Error ? error.message : String(error), secrets)}\n`,
    );
    return 4;
  }
}
