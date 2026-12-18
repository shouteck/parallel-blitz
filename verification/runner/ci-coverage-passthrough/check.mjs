import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planMigration } from "../../../dist/engine/index.js";
import { findCiProblems } from "../../../dist/runner/ci-commands.js";

const summarize = (rows) =>
  JSON.stringify(
    rows.map((row) => ({
      file: row.file,
      reason: row.reason,
      flag: row.flag,
    })),
  );
const writeRepo = (name, command) => {
  const work = path.join(base, name);
  fs.mkdirSync(path.join(work, ".github", "workflows"), { recursive: true });
  fs.mkdirSync(path.join(work, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(work, "package.json"),
    `${JSON.stringify(
      {
        name: `ci-coverage-passthrough-${name}`,
        private: true,
        version: "0.0.0",
        type: "module",
        scripts: {
          test: "jest",
        },
        devDependencies: {
          jest: "29.7.0",
          typescript: "6.0.3",
        },
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(work, "tsconfig.json"),
    `${JSON.stringify(
      { compilerOptions: { types: ["jest"], noEmit: true } },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(work, "src", "example.test.ts"),
    'test("example", () => {\n  expect(true).toBe(true);\n});\n',
  );
  fs.writeFileSync(
    path.join(work, ".github", "workflows", "test.yml"),
    [
      "name: CI",
      "on: push",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      `      - run: ${command}`,
      "",
    ].join("\n"),
  );
  return work;
};
let rowsA;
let rowsB;
let rowsC;
let rowsD;
let rowsE;
let plan;
let base;
beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-ci-coverage-passthrough-")),
  );
  const caseA = writeRepo("npm-coverage", "npm test -- --coverage");
  rowsA = await findCiProblems(caseA);

  const caseB = writeRepo("npm-coverage-planned", "npm test -- --coverage");
  rowsB = await findCiProblems(caseB, undefined, {
    coveragePlanned: true,
  });

  const caseC = writeRepo("npm-coverage-value", "npm test -- --coverage=true");
  rowsC = await findCiProblems(caseC, undefined, {
    coveragePlanned: true,
  });

  const caseD = writeRepo("npm-coverage-and-ci", "npm test -- --coverage --ci");
  rowsD = await findCiProblems(caseD, undefined, {
    coveragePlanned: true,
  });

  const caseE = writeRepo("yarn-coverage-planned", "yarn test --coverage");
  rowsE = await findCiProblems(caseE, undefined, {
    coveragePlanned: true,
  });

  plan = await planMigration(caseA, { ciCoverage: true });
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("ci-coverage-passthrough: (a) unplanned npm coverage is reported once", () => {
  assert.equal(
    rowsA.length,
    1,
    `(a) expected one row, got ${summarize(rowsA)}`,
  );
});

test("ci-coverage-passthrough: (a) the row carries the --coverage flag", () => {
  assert.equal(
    rowsA[0]?.flag,
    "--coverage",
    `(a) expected flag --coverage, got ${summarize(rowsA)}`,
  );
});

test("ci-coverage-passthrough: (a) the halt text names the --coverage flag", () => {
  assert.equal(
    rowsA[0]?.reason,
    "Halted: Workflow .github/workflows/test.yml passes Jest-specific flag --coverage to test script.",
    `(a) halt text changed: ${JSON.stringify(rowsA[0]?.reason)}`,
  );
});

test("ci-coverage-passthrough: (b) planned npm coverage is not reported", () => {
  assert.equal(
    rowsB.length,
    0,
    `(b) expected no rows, got ${summarize(rowsB)}`,
  );
});

test("ci-coverage-passthrough: (c) --coverage=true is reported once", () => {
  assert.ok(
    rowsC.length === 1 && rowsC[0]?.flag === "--coverage=true",
    `(c) expected one halt for --coverage=true, got ${summarize(rowsC)}`,
  );
});

test("ci-coverage-passthrough: (d) --ci is reported once", () => {
  assert.ok(
    rowsD.length === 1 && rowsD[0]?.flag === "--ci",
    `(d) expected one halt for --ci, got ${summarize(rowsD)}`,
  );
});

test("ci-coverage-passthrough: (e) planned yarn coverage is not reported", () => {
  assert.equal(
    rowsE.length,
    0,
    `(e) expected no rows, got ${summarize(rowsE)}`,
  );
});

test("ci-coverage-passthrough: (f) testCommand.ciCoverage is true", () => {
  assert.equal(
    plan.testCommand.ciCoverage,
    true,
    `(f) expected testCommand.ciCoverage true, got ${JSON.stringify(plan.testCommand)}`,
  );
});
