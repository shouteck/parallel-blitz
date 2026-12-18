import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertCiNodeVersionsInScope } from "../../../dist/runner/preflight.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "fixture");
const errorMessage = (error) =>
  error instanceof Error ? error.message : String(error);
const cases = [
  {
    name: "color2k-node6",
    workflow: "color2k.yml",
    result: null,
  },
  {
    name: "color2k-npm-test",
    workflow: "color2k-npm-test.yml",
    refusal:
      "CI workflows test Node versions outside ^18 || ^20 || ^22 || >=24: 6",
  },
  {
    name: "child-process",
    workflow: "child-process.yml",
    refusal:
      "CI workflows test Node versions outside ^18 || ^20 || ^22 || >=24: 6",
  },
  {
    name: "trailing",
    workflow: "trailing.yml",
    result: null,
  },
  {
    name: "matrix",
    workflow: "matrix.yml",
    result: null,
    lowest: 18,
  },
  {
    name: "matrix-16",
    workflow: "matrix-16.yml",
    refusal:
      "CI workflows test Node versions outside ^18 || ^20 || ^22 || >=24: 16",
  },
  {
    name: "matrix-node-version",
    workflow: "matrix-node-version.yml",
    result: null,
  },
  {
    name: "env-node-version",
    workflow: "env-node-version.yml",
    result: null,
  },
  {
    name: "nvm-matrix",
    workflow: "nvm-matrix.yml",
    refusal:
      "CI workflows test Node versions outside ^18 || ^20 || ^22 || >=24: 14",
  },
  {
    name: "local-action",
    workflow: "local-action.yml",
    refusal:
      "CI workflows test Node versions outside ^18 || ^20 || ^22 || >=24: 16",
  },
  {
    name: "checkout-path",
    workflow: "checkout-path.yml",
    result: null,
    nvmrc: "24\n",
  },
  {
    name: "checkout-path-other-repo",
    workflow: "checkout-path-other-repo.yml",
    refusal: "unreadable:release/.nvmrc",
  },
  {
    name: "checkout-path-no-prefix",
    workflow: "checkout-path-no-prefix.yml",
    refusal: "unreadable:.nvmrc",
  },
  {
    name: "step-output-nvmrc",
    workflow: "step-output-nvmrc.yml",
    result: null,
    nvmrc: "v24\n",
    lowest: 24,
  },
  {
    name: "step-output-not-nvmrc",
    workflow: "step-output-not-nvmrc.yml",
    refusal:
      "CI workflows contain only indirect matrix expressions, so parallel-blitz cannot prove the Node range",
  },
];
let base;
beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-node-step-scope-")),
  );
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("node-step-scope: CI Node version fixtures follow the scope expectations", async () => {
  for (const testCase of cases) {
    const work = path.join(base, testCase.name);
    fs.mkdirSync(path.join(work, ".github", "workflows"), {
      recursive: true,
    });
    fs.cpSync(path.join(fixture, "scripts"), path.join(work, "scripts"), {
      recursive: true,
    });
    fs.copyFileSync(
      path.join(fixture, "workflows", testCase.workflow),
      path.join(work, ".github", "workflows", "test.yml"),
    );
    if (testCase.nvmrc !== undefined) {
      fs.writeFileSync(path.join(work, ".nvmrc"), testCase.nvmrc);
    }

    let result;
    let error = null;
    try {
      result = await assertCiNodeVersionsInScope(work);
    } catch (caught) {
      error = caught;
    }

    if (testCase.refusal !== undefined) {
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
    } else {
      assert.equal(
        error,
        null,
        `${testCase.name}: unexpected refusal: ${errorMessage(error)}`,
      );
      assert.equal(
        result?.notice,
        testCase.result,
        `${testCase.name}: expected ${JSON.stringify(testCase.result)}, got ${JSON.stringify(result)}`,
      );
      if (testCase.lowest !== undefined) {
        assert.equal(
          result?.lowestConcreteMajor,
          testCase.lowest,
          `${testCase.name}: expected lowest ${testCase.lowest}, got ${JSON.stringify(result)}`,
        );
      }
    }
  }
});
