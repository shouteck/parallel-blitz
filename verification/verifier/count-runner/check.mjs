// Proves the assertion counter leaves inline snapshots intact and still counts
// snapshot assertions. Usage: node verification/verifier/count-runner/check.mjs
// (after `pnpm build`). Installs Vitest into a temporary copy of the fixture.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareCountRunner } from "../../../dist/verifier/count-runner.js";

import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
const here = path.dirname(fileURLToPath(import.meta.url));
let work;
let beforeText;
let json;
let counter;
const expected = {
  "test/counts.test.js > two inline snapshots and one matcher": {
    status: "passed",
    count: 3,
  },
  "test/counts.test.js > file snapshot and inline error snapshot": {
    status: "passed",
    count: 2,
  },
  "test/counts.test.js > inline snapshot in a helper called twice": {
    status: "passed",
    count: 3,
  },
  "test/mismatch.test.js > a mismatched inline snapshot still fails": {
    status: "failed",
    count: 0,
  },
};

beforeAll(async () => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-count-runner-")),
  );
  fs.cpSync(path.join(here, "fixture"), work, { recursive: true });
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const install = spawnSync(
    npm,
    ["install", "--no-audit", "--no-fund", "--ignore-scripts"],
    { cwd: work, encoding: "utf8" },
  );
  if (install.status !== 0)
    throw new Error(`npm install failed: ${install.stderr}`);
  beforeText = fs.readFileSync(
    path.join(work, "test/mismatch.test.js"),
    "utf8",
  );
  counter = await prepareCountRunner(work);
  const report = path.join(work, "report.json");
  spawnSync(
    process.execPath,
    [
      counter.driver,
      "run",
      "--reporter=json",
      `--outputFile=${report}`,
      "--includeTaskLocation",
      "--update=none",
      "--coverage.enabled=false",
    ],
    { cwd: work, encoding: "utf8", env: { ...process.env, CI: "true" } },
  );
  await counter.cleanup();
  json = JSON.parse(fs.readFileSync(report, "utf8"));
});
afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});
test("count-runner: every result file collects tests", () => {
  for (const file of json.testResults) {
    assert.ok(
      file.assertionResults.length > 0,
      `${file.name}: no tests collected
${String(file.message ?? "").slice(0, 300)}`,
    );
  }
});
test("count-runner: statuses, counts, and inline snapshot call sites are intact", () => {
  for (const file of json.testResults) {
    const rel = path.relative(work, file.name).split(path.sep).join("/");
    for (const a of file.assertionResults) {
      const key = `${rel} > ${a.title}`;
      const want = expected[key];
      const count = a.meta?.[counter.metaKey];
      const failure = (a.failureMessages ?? []).join("\n");
      assert.notEqual(want, undefined, `unexpected test: ${key}`);
      assert.equal(
        a.status,
        want.status,
        `${key}: ${a.status}, expected ${want.status}\n${failure.slice(0, 300)}`,
      );
      if (want.status === "passed")
        assert.equal(
          count,
          want.count,
          `${key}: counted ${count}, expected ${want.count}`,
        );
      assert.doesNotMatch(
        failure,
        /cannot be called at the same location/,
        `${key}: inline snapshot call site was corrupted`,
      );
    }
  }
});
test("count-runner: every expected test is present", () => {
  const seen = new Set();
  for (const file of json.testResults) {
    const rel = path.relative(work, file.name).split(path.sep).join("/");
    for (const a of file.assertionResults) seen.add(`${rel} > ${a.title}`);
  }
  for (const key of Object.keys(expected))
    assert.ok(seen.has(key), `missing test: ${key}`);
});
test("count-runner: verification does not rewrite a test file", () => {
  assert.equal(
    fs.readFileSync(path.join(work, "test/mismatch.test.js"), "utf8"),
    beforeText,
    "a test file was rewritten during verification",
  );
});
