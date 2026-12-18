import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findCiProblems } from "../../../dist/runner/ci-commands.js";

// A CI step that calls a package script the migration rewrites to Vitest
// (here `jest --coverage` becomes `vitest run --coverage`) is not a halt.
let base;
let rows;
beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-ci-rewritten-script-")),
  );
  fs.mkdirSync(path.join(base, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(
    path.join(base, "package.json"),
    `${JSON.stringify(
      {
        name: "ci-rewritten-script",
        private: true,
        scripts: { test: "jest", "test:coverage": "jest --coverage" },
        devDependencies: { jest: "29.7.0" },
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(base, ".github", "workflows", "ci.yml"),
    [
      "name: CI",
      "on: push",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: npm run test:coverage",
      "",
    ].join("\n"),
  );
  rows = await findCiProblems(base);
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("ci-rewritten-script: npm run test:coverage (jest --coverage) is not a halt", () => {
  assert.deepEqual(rows, []);
});
