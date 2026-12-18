import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertCiNodeVersionsInScope } from "../../../dist/runner/preflight.js";

const errorMessage = (error) =>
  error instanceof Error ? error.message : String(error);
const writeRepo = (name, workflow) => {
  const work = path.join(base, name);
  fs.mkdirSync(path.join(work, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(
    path.join(work, ".github", "workflows", "test.yml"),
    workflow,
  );
  return work;
};
const cases = [
  {
    name: "matrix-floating",
    workflow: `name: matrix-floating
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node: ['lts/*', current]
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node }}
      - run: npm test
`,
    refusal: null,
  },
  {
    name: "latest",
    workflow: `name: latest
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: latest
      - run: npm test
`,
    refusal: null,
  },
  {
    name: "node",
    workflow: `name: node
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: node
      - run: npm test
`,
    refusal: null,
  },
  {
    name: "env-floating",
    workflow: `name: env-floating
on: [push]
env:
  NODEJS: lts/*
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: \${{ env.NODEJS }}
      - run: npm test
`,
    refusal: null,
  },
  {
    name: "lts-minus-one",
    workflow: `name: lts-minus-one
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: lts/-1
      - run: npm test
`,
    refusal:
      "CI workflows use unpinned or unsupported Node version expressions: lts/-1",
  },
  {
    name: "lts-hydrogen",
    workflow: `name: lts-hydrogen
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: lts/hydrogen
      - run: npm test
`,
    refusal:
      "CI workflows use unpinned or unsupported Node version expressions: lts/hydrogen",
  },
  {
    name: "latest-20",
    workflow: `name: latest-20
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: latest-20
      - run: npm test
`,
    refusal:
      "CI workflows use unpinned or unsupported Node version expressions: latest-20",
  },
  {
    name: "mixed-matrix",
    workflow: `name: mixed-matrix
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node: [18, 'lts/*']
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node }}
      - run: npm test
`,
    refusal: null,
    lowest: 18,
  },
  {
    name: "indirect-matrix-only",
    workflow: `name: indirect-matrix-only
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix: "\${{ fromJSON(inputs.matrix) }}"
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node }}
      - run: npm test
`,
    refusal:
      "CI workflows contain only indirect matrix expressions, so parallel-blitz cannot prove the Node range",
  },
];
let base;
beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-floating-node-")),
  );
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("floating-node: floating Node versions follow the workflow expectations", async () => {
  for (const testCase of cases) {
    const work = writeRepo(testCase.name, testCase.workflow);
    let result;
    let error = null;
    try {
      result = await assertCiNodeVersionsInScope(work);
    } catch (caught) {
      error = caught;
    }

    if (testCase.refusal === null) {
      assert.equal(
        error,
        null,
        `${testCase.name}: unexpected refusal: ${errorMessage(error)}`,
      );
      assert.equal(
        result?.notice,
        null,
        `${testCase.name}: expected null notice, got ${JSON.stringify(result)}`,
      );
      if (testCase.lowest !== undefined) {
        assert.equal(
          result?.lowestConcreteMajor,
          testCase.lowest,
          `${testCase.name}: expected lowest ${testCase.lowest}, got ${JSON.stringify(result)}`,
        );
      }
    } else {
      assert.ok(
        error instanceof Error && error.name === "Refusal",
        `${testCase.name}: expected a Refusal, got ${
          error === null ? JSON.stringify(result) : errorMessage(error)
        }`,
      );
      assert.ok(
        errorMessage(error).includes(testCase.refusal),
        `${testCase.name}: refusal ${JSON.stringify(errorMessage(error))} does not name ${JSON.stringify(testCase.refusal)}`,
      );
    }
  }
});
