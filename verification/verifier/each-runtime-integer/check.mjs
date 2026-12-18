// Proves run-time integer captures in .each rows pair by position without
// widening string, row-count or status matching.
import assert from "node:assert/strict";
import { test, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  captureBaseline,
  compareTestParityRows,
  repairEachTitleParity,
  testKey,
} from "../../../dist/verifier/index.js";

const work = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-each-runtime-integer-")),
);
const file = "tests/integration/oauth-registration-persistence.test.ts";
const template = "persists client metadata and honors secret expiry %s";
const source = `it.each([0, Math.floor(Date.now() / 1000) + 3600, undefined])("${template}", async (value) => {});
`;

afterAll(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function makeRows(titles, statuses = []) {
  const ordinals = new Map();
  const keys = [];
  const tests = new Map();
  for (const [index, title] of titles.entries()) {
    const base = JSON.stringify([file, [], title]);
    const ordinal = ordinals.get(base) ?? 0;
    ordinals.set(base, ordinal + 1);
    const key = testKey({ file, ancestors: [], title, ordinal });
    keys.push(key);
    tests.set(key, statuses[index] ?? "passed");
  }
  return { keys, tests };
}

function titled(value) {
  return template.replace("%s", String(value));
}

function writeBaselineRepo(root) {
  fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), source);
  fs.writeFileSync(
    path.join(root, "package.json"),
    `${JSON.stringify({ scripts: { test: "jest" } }, null, 2)}\n`,
  );
  fs.mkdirSync(path.join(root, "node_modules", "jest", "bin"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(root, "node_modules", "jest", "bin", "jest.js"),
    "",
  );
}

function jestReport(root, titles) {
  return {
    numTotalTests: titles.length,
    testResults: [
      {
        name: path.join(root, file),
        status: "passed",
        message: "",
        assertionResults: titles.map((title) => ({
          title,
          ancestorTitles: [],
          status: "passed",
          failureMessages: [],
          numPassingAsserts: 1,
        })),
      },
    ],
  };
}

function baselineExec(root, reports) {
  let run = 0;
  return {
    run: async (req) => {
      const output = req.argv.find((arg) => arg.startsWith("--outputFile="));
      if (output !== undefined && String(req.argv[1]).includes("jest")) {
        const report = reports[run] ?? reports.at(-1);
        run += 1;
        fs.writeFileSync(
          output.slice("--outputFile=".length),
          JSON.stringify(report),
        );
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (req.argv[0] === "git" && req.argv.includes("ls-files")) {
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (String(req.argv[1]).endsWith("typecheck-probe.cjs")) {
        fs.writeFileSync(
          req.argv[2],
          JSON.stringify({ ok: true, diagnostics: [], jestTypesConfigs: [] }),
        );
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      return {
        code: 1,
        stdout: "",
        stderr: `unexpected command: ${req.argv.join(" ")}`,
        timedOut: false,
      };
    },
  };
}

async function captureMcphubBaseline() {
  const root = path.join(work, "baseline-repo");
  writeBaselineRepo(root);
  const reports = [1765300000, 1765300001, 1765300002].map((timestamp) =>
    jestReport(root, [titled(0), titled(timestamp), titled("undefined")]),
  );
  const plan = {
    testCommand: { env: {}, jestArgs: [], coverage: false },
    editable: { tests: [], setup: [], snapshots: [], config: [], meta: [] },
  };
  return captureBaseline(root, plan, baselineExec(root, reports), { env: {} });
}

function execWithSource(sourceText) {
  return {
    run: async (req) => {
      if (req.argv[0] === "git" && req.argv.includes("show")) {
        return { code: 0, stdout: sourceText, stderr: "", timedOut: false };
      }
      return {
        code: 1,
        stdout: "",
        stderr: `unexpected command: ${req.argv.join(" ")}`,
        timedOut: false,
      };
    },
  };
}

async function runRepair(jestTitles, vitestTitles, options = {}) {
  const root = path.join(work, options.name ?? "repair-repo");
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), options.source ?? source);
  const jest = makeRows(jestTitles, options.jestStatuses ?? []);
  const vitest = makeRows(vitestTitles, options.vitestStatuses ?? []);
  const initial = compareTestParityRows(jest.tests, vitest.tests);
  const result = await repairEachTitleParity({
    repoRoot: root,
    baseline: jest.tests,
    vitest: vitest.tests,
    agentWrites: [],
    exec: execWithSource(options.source ?? source),
    env: { env: {} },
    problems: initial,
  });
  return { initial, result };
}

test("each-runtime-integer: mcphub baseline shape pairs and passes", async () => {
  let error = null;
  let baseline = null;
  try {
    baseline = await captureMcphubBaseline();
  } catch (caught) {
    error = caught;
  }
  assert.equal(
    error,
    null,
    `mcphub baseline was refused: ${error instanceof Error ? error.message : String(error)}`,
  );
  assert.equal(baseline.tests.size, 3);
});

test("each-runtime-integer: mcphub Jest-vs-Vitest shape pairs by position", async () => {
  const outcome = await runRepair(
    [titled(0), titled(1765300100), titled("undefined")],
    [titled(0), titled(1765300200), titled("undefined")],
    { name: "positive" },
  );
  assert.equal(
    outcome.result.problems.length,
    0,
    `expected runtime-integer rows to pair: ${JSON.stringify(outcome.result.problems)}`,
  );
  assert.equal(outcome.result.runtimeIntegerRows, 1);
});

test("each-runtime-integer: a differing string capture stays a mismatch", async () => {
  const outcome = await runRepair([titled("alpha")], [titled("beta")], {
    name: "string-negative",
  });
  assert.ok(
    outcome.result.problems.length > 0,
    "string capture difference was incorrectly paired",
  );
  assert.equal(outcome.result.runtimeIntegerRows ?? 0, 0);
});

test("each-runtime-integer: different template row counts stay a mismatch", async () => {
  const outcome = await runRepair(
    [titled(0), titled(1765300100), titled("undefined")],
    [titled(0), titled(1765300200)],
    { name: "count-negative" },
  );
  assert.ok(
    outcome.result.problems.length > 0,
    "different row counts were incorrectly paired",
  );
  assert.equal(outcome.result.runtimeIntegerRows ?? 0, 0);
});

test("each-runtime-integer: a status difference stays a mismatch", async () => {
  const outcome = await runRepair(
    [titled(0), titled(1765300100), titled("undefined")],
    [titled(0), titled(1765300200), titled("undefined")],
    {
      name: "status-negative",
      vitestStatuses: ["passed", "failed", "passed"],
    },
  );
  assert.ok(
    outcome.result.problems.length > 0,
    "status difference was incorrectly paired",
  );
  assert.equal(outcome.result.runtimeIntegerRows ?? 0, 0);
});
