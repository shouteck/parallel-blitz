// Runs every repository check in sequence and fails on any non-PASS. This is
// the one verification command: CI runs it on every pull request, and every
// pull request carries its final line.
//
// Usage: node scripts/verify.mjs   (also `pnpm verify` and `pnpm test`)
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// All black-box checks in one Vitest run (two projects, see
// vitest.verify.config.mjs). A check file that collects no tests fails: it
// would otherwise pass silently.
function runChecks() {
  const reportDir = mkdtempSync(path.join(os.tmpdir(), "pb-verify-"));
  const reportFile = path.join(reportDir, "results.json");
  try {
    const result = spawnSync(
      process.execPath,
      [
        path.join(root, "node_modules/vitest/vitest.mjs"),
        "run",
        "--config",
        "vitest.verify.config.mjs",
        "--reporter=default",
        "--reporter=json",
        `--outputFile.json=${reportFile}`,
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    let report = { testResults: [] };
    try {
      report = JSON.parse(readFileSync(reportFile, "utf8"));
    } catch {
      // No report: the run died; its exit status says so.
    }
    const results = report.testResults ?? [];
    const empty = results
      .filter((file) => (file.assertionResults ?? []).length === 0)
      .map((file) => path.relative(root, file.name));
    const tests = results.reduce(
      (sum, file) => sum + (file.assertionResults ?? []).length,
      0,
    );
    const pass = result.status === 0 && empty.length === 0;
    const summary = empty.length
      ? `checks: FAIL (no tests ran in ${empty.join(", ")})`
      : `checks: ${pass ? "PASS" : "FAIL"} (${String(results.length)} files, ${String(tests)} tests)`;
    return {
      status: pass ? 0 : 1,
      stdout: `${result.stdout ?? ""}${result.stderr ?? ""}\n${summary}\n`,
      stderr: "",
    };
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
}

const node = process.execPath;
const steps = [
  ["pnpm typecheck", "pnpm", ["typecheck"]],
  ["pnpm build", "pnpm", ["build"]],
  ["pnpm lint", "pnpm", ["lint"]],
  ["pnpm format:check", "pnpm", ["format:check"]],
  ["pnpm deps", "pnpm", ["deps"]],
  ["fixtures", node, ["verification/fixtures/run-fixtures.mjs"]],
  ["checks", runChecks],
  ["governance registry", node, ["scripts/governance/registry.mjs"]],
  [
    "governance complexity ledger",
    node,
    ["scripts/governance/complexity.mjs", "--check"],
  ],
  ["stats chart", node, ["scripts/stats/chart.mjs", "--check"]],
];
steps.push(
  ["action build", node, ["action/build.mjs"]],
  [
    "canary standalone-action",
    node,
    ["verification/canary/standalone-action.mjs"],
  ],
  ["action bundle unchanged", "git", ["diff", "--exit-code", "--", "action"]],
);

const failures = [];
for (const [label, command, args] of steps) {
  const started = Date.now();
  const result =
    typeof command === "function"
      ? command()
      : spawnSync(command, args, {
          cwd: root,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const lastLine =
    output.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "(no output)";
  // A step passes only on exit 0; a check that prints FAIL is a failure even
  // if it exits 0.
  const passed = result.status === 0 && !/\bFAIL\b/.test(lastLine);
  console.log(`${passed ? "PASS" : "FAIL"}  ${label}  (${seconds} s)`);
  if (!passed) {
    failures.push(label);
    const tail = output.trim().split(/\r?\n/).slice(-40).join("\n");
    console.log(tail.replace(/^/gm, "    | "));
  }
}

const total = steps.length;
console.log(
  failures.length === 0
    ? `verify: PASS (${String(total)}/${String(total)})`
    : `verify: FAIL (${String(total - failures.length)}/${String(total)}; failing: ${failures.join(", ")})`,
);
process.exit(failures.length === 0 ? 0 : 1);
