// A failing or flaky Jest baseline is recorded, not refused: tests that already
// fail are kept as failed, tests whose result changes between runs are set
// aside, and a run with no usable report leaves the baseline unavailable.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterAll, test } from "vitest";
import { captureBaseline } from "../../../dist/verifier/index.js";

const repo = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-baseline-partial-")),
);
fs.mkdirSync(path.join(repo, ".git"));
fs.mkdirSync(path.join(repo, "node_modules", "jest", "bin"), {
  recursive: true,
});
fs.writeFileSync(path.join(repo, "node_modules", "jest", "bin", "jest.js"), "");
fs.writeFileSync(path.join(repo, "package.json"), '{"name":"fixture"}\n');

afterAll(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

const plan = {
  testCommand: { env: {}, jestArgs: [], coverage: false },
  editable: { tests: [], setup: [], snapshots: [], config: [], meta: [] },
};
const env = { env: { PATH: process.env.PATH ?? "" } };

function report(statuses, brokenFiles = []) {
  const files = new Map();
  for (const [title, status] of Object.entries(statuses)) {
    const rows = files.get("a.test.js") ?? [];
    rows.push({
      ancestorTitles: [],
      title,
      status,
      numPassingAsserts: status === "passed" ? 1 : 0,
      failureMessages: status === "failed" ? ["boom"] : [],
    });
    files.set("a.test.js", rows);
  }
  return {
    numTotalTests: Object.keys(statuses).length,
    testResults: [
      ...[...files].map(([file, assertionResults]) => ({
        name: path.join(repo, file),
        status: assertionResults.some((row) => row.status === "failed")
          ? "failed"
          : "passed",
        assertionResults,
      })),
      ...brokenFiles.map((file) => ({
        name: path.join(repo, file),
        status: "failed",
        assertionResults: [],
        message: "Cannot find module",
      })),
    ],
  };
}

// Each Jest call writes the next report (or nothing, for null) and exits 1
// when the report has a failure.
function fakeExec(reports) {
  let call = 0;
  return {
    run: async (req) => {
      if (req.argv[0] === "git") {
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (path.basename(String(req.argv[1])) === "typecheck-probe.cjs") {
        fs.writeFileSync(
          req.argv[2],
          JSON.stringify({
            ok: true,
            typescriptVersion: "check-stub",
            configFile: "tsconfig.json",
            diagnostics: [],
            jestTypesConfigs: [],
          }),
        );
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      const json = reports[call];
      call += 1;
      const output = req.argv.find((arg) => arg.startsWith("--outputFile="));
      if (json !== null && output !== undefined) {
        fs.writeFileSync(
          output.slice("--outputFile=".length),
          JSON.stringify(json),
        );
      }
      const failed =
        json === null ||
        json.testResults.some((file) => file.status === "failed");
      return { code: failed ? 1 : 0, stdout: "", stderr: "", timedOut: false };
    },
  };
}

const stable = report({ adds: "passed", rounds: "failed" });
const failing = await captureBaseline(
  repo,
  plan,
  fakeExec([stable, stable, stable]),
  env,
);
const flaky = await captureBaseline(
  repo,
  plan,
  fakeExec([
    report({ adds: "passed", timer: "passed" }),
    report({ adds: "passed", timer: "failed" }),
    report({ adds: "passed", timer: "passed" }),
  ]),
  env,
);
const broken = report({ adds: "passed" }, ["b.test.js"]);
const notLoading = await captureBaseline(
  repo,
  plan,
  fakeExec([broken, broken, broken]),
  env,
);
const none = await captureBaseline(
  repo,
  plan,
  fakeExec([null, null, null]),
  env,
);

test("baseline-partial: a test that fails under Jest is kept as failed", () => {
  assert.deepEqual([...failing.tests.values()].sort(), ["failed", "passed"]);
  assert.equal(failing.unavailable, undefined);
  assert.ok(
    failing.notes?.some((note) => note.startsWith("1 test already failed")),
    JSON.stringify(failing.notes),
  );
});

test("baseline-partial: a test whose result changes between runs is set aside", () => {
  assert.equal(flaky.flaky?.length, 1);
  assert.ok(flaky.flaky?.[0]?.includes("timer"), JSON.stringify(flaky.flaky));
  assert.ok(
    flaky.notes?.some((note) => note.includes("changed result")),
    JSON.stringify(flaky.notes),
  );
});

test("baseline-partial: a test file that does not load is named", () => {
  assert.ok(
    notLoading.notes?.some(
      (note) => note.includes("failed to run") && note.includes("b.test.js"),
    ),
    JSON.stringify(notLoading.notes),
  );
});

test("baseline-partial: no usable report leaves the baseline unavailable", () => {
  assert.equal(none.tests.size, 0);
  assert.ok(none.unavailable?.includes("no report"), none.unavailable);
});
