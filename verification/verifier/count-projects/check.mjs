// Proves the counting runner is injected into both file-based and inline
// Vitest projects. Usage: node verification/verifier/count-projects/check.mjs
// (after `pnpm build`). Installs Vitest into a temporary copy of the fixture.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareCountRunner } from "../../../dist/verifier/count-runner.js";
import { compareAssertionCounts } from "../../../dist/verifier/assertion-counts.js";

import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
const here = path.dirname(fileURLToPath(import.meta.url));
let work;
let run;
let projects;
let counter;
let seen;
let missing;
const expected = new Map([
  ["packages/file/src/file.test.js > file project assertions", 2],
  ["inline/inline.test.js > inline project assertion", 1],
]);

beforeAll(async () => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-count-projects-")),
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
  counter = await prepareCountRunner(work);
  const report = path.join(work, "report.json");
  run = spawnSync(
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
  projects = fs.existsSync(counter.projectsFile)
    ? JSON.parse(fs.readFileSync(counter.projectsFile, "utf8"))
    : [];
  const metaKey = counter.metaKey;
  await counter.cleanup();
  const json = JSON.parse(fs.readFileSync(report, "utf8"));
  seen = new Map();
  for (const file of json.testResults) {
    const rel = path.relative(work, file.name).split(path.sep).join("/");
    for (const assertion of file.assertionResults)
      seen.set(`${rel} > ${assertion.title}`, assertion.meta?.[metaKey]);
  }
  const missingKey = JSON.stringify([
    "packages/file/src/file.test.js",
    [],
    "file project assertions",
    0,
  ]);
  missing = compareAssertionCounts({
    jest: [new Map([[missingKey, 2]])],
    vitest: new Map(),
    concurrentFiles: new Set(),
    vitestProjectByKey: new Map([[missingKey, "file-project"]]),
  });
});
afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});
test("count-projects: instrumented Vitest exits zero", () => {
  assert.equal(
    run.status,
    0,
    `vitest exited ${run.status}
${run.stderr}
${run.stdout}`,
  );
});
test("count-projects: file and inline projects write metadata", () => {
  const names = new Set(projects.map((project) => project.name));
  for (const name of ["file-project", "inline-project"])
    assert.ok(names.has(name), `missing project metadata for ${name}`);
});
test("count-projects: both project shapes report assertion counts", () => {
  for (const [key, count] of expected) {
    assert.ok(seen.has(key), `missing test: ${key}`);
    assert.equal(
      seen.get(key),
      count,
      `${key}: counted ${seen.get(key)}, expected ${count}`,
    );
  }
});
test("count-projects: missing project counts name the project", () => {
  assert.deepEqual(
    missing.problems,
    ["measurement-invalid: assertion counts missing for project file-project"],
    `unexpected project failure detail: ${missing.problems.join("; ")}`,
  );
});
