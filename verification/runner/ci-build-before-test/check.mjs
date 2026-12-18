import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import { detectCiBuildStepsBeforeTest } from "../../../dist/runner/ci-commands.js";

let root;
let withFlag;
let withoutFlag;

beforeAll(async () => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-ci-build-before-test-")),
  );
  fs.mkdirSync(path.join(root, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "package.json"),
    `${JSON.stringify(
      {
        scripts: {
          prebuild: "node generate.js",
          build: "tsc",
          lint: "eslint .",
          test: "jest",
          "build:late": "node late.js",
          "build:other": "node other.js",
          generate: "node generate.js",
        },
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(root, ".github", "workflows", "ci.yml"),
    [
      "name: ci",
      "on: push",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: npm ci",
      "      - run: npm run lint",
      "      - run: npm run build",
      "      - run: |",
      "          npm run generate",
      "          git diff --exit-code",
      "      - run: npm test",
      "      - run: npm run build:late",
      "  other:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: npm run build:other",
      "",
    ].join("\n"),
  );
  const packageJson = fs.readFileSync(path.join(root, "package.json"), "utf8");
  withFlag = await detectCiBuildStepsBeforeTest(root, packageJson, "test", {
    runPretestBuild: true,
  });
  withoutFlag = await detectCiBuildStepsBeforeTest(root, packageJson, "test", {
    runPretestBuild: false,
  });
});

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test("ci-build-before-test: (a) collects build when pre-test builds run", () => {
  assert.deepEqual(
    withFlag,
    ["build"],
    `(a) expected build only with the flag, got ${JSON.stringify(withFlag)}`,
  );
});

test("ci-build-before-test: (b) collects nothing when pre-test builds are off", () => {
  assert.equal(
    withoutFlag.length,
    0,
    `(b) steps were collected without the flag: ${JSON.stringify(withoutFlag)}`,
  );
});
