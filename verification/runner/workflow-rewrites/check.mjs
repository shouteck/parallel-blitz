import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyWorkflowRewrites,
  findCiProblems,
  workflowJestRewrites,
} from "../../../dist/runner/ci-commands.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rewriteKey = (rewrite) => `${rewrite.file}:${String(rewrite.line)}`;
const replaceLines = (source, rewrites) => {
  const lines = source.split("\n");
  for (const rewrite of rewrites) {
    if (lines[rewrite.line - 1] !== rewrite.before)
      throw new Error(
        `fixture drifted at ${rewrite.file}:${String(rewrite.line)}`,
      );
    lines[rewrite.line - 1] = rewrite.after;
  }
  return lines.join("\n");
};
let packageTestFile;
let workflowFiles;
let originals;
let unrewrittenCiRows;
let coverageOffHalt;
let rewrites;
let byKey;
let expected;
let unrewritten;
let nonJestRewrites;
let target;
let original;
let changed;
let refused;
let refusedContent;
let ciRows;
let packageTestRows;
let coexistRows;
let noCoexistRows;
let work;
beforeAll(async () => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-workflow-rewrites-")),
  );
  fs.cpSync(path.join(here, "fixture"), work, { recursive: true });
  const localBinaries = path.join(
    work,
    ".github/workflows/local-binaries.yaml",
  );
  fs.writeFileSync(
    localBinaries,
    fs
      .readFileSync(localBinaries, "utf8")
      .replace(
        '      - run: "jest --silent" # single quotes stay',
        "      - run: 'jest --silent' # single quotes stay",
      ),
  );
  packageTestFile = ".github/workflows/package-test.yml";
  const packageTestNegativeFile = ".github/workflows/package-test-negative.yml";
  const jestPackageJson = `${JSON.stringify(
    {
      scripts: {
        test: "jest --config jestconfig.json --coverage",
      },
    },
    null,
    2,
  )}\n`;
  fs.writeFileSync(path.join(work, "package.json"), jestPackageJson);
  fs.writeFileSync(
    path.join(work, packageTestFile),
    [
      "name: package test passthrough",
      "on: push",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: yarn test --runInBand",
      "      - run: npm test -- --ci --coverage",
      "      - run: npm test -- --runInBand",
      "      - run: pnpm test -i --coverage",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(work, packageTestNegativeFile),
    [
      "name: package test passthrough negatives",
      "on: push",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: yarn test --coverage",
      "      - run: yarn test --runInBand --watch",
      "",
    ].join("\n"),
  );
  workflowFiles = [
    ".github/workflows/local-binaries.yaml",
    packageTestFile,
    packageTestNegativeFile,
    ".github/workflows/tests.yml",
  ];
  originals = new Map(
    workflowFiles.map((file) => [
      file,
      fs.readFileSync(path.join(work, file), "utf8"),
    ]),
  );
  unrewrittenCiRows = await findCiProblems(work);
  coverageOffHalt =
    "Halted: Workflow .github/workflows/tests.yml runs Jest directly (npx jest --coverage=false), which this migration removes.";
  rewrites = await workflowJestRewrites(work);
  byKey = new Map(rewrites.map((rewrite) => [rewriteKey(rewrite), rewrite]));
  expected = [
    {
      file: ".github/workflows/tests.yml",
      line: 12,
      before: "      - run: npx jest --coverage",
      after: "      - run: npx vitest run --coverage",
      coverage: true,
    },
    {
      file: ".github/workflows/tests.yml",
      line: 24,
      before: "      - run: npx jest --coverage=false",
      after: "      - run: npx vitest run --coverage=false",
      coverage: false,
    },
    {
      file: ".github/workflows/tests.yml",
      line: 13,
      before: '      - run: "npx jest --silent" # keep this comment',
      after: '      - run: "npx vitest run --silent" # keep this comment',
      coverage: false,
    },
    {
      file: ".github/workflows/tests.yml",
      line: 14,
      before: "      - run: jest --ci --silent",
      after: "      - run: vitest run --silent",
      coverage: false,
    },
    {
      file: ".github/workflows/local-binaries.yaml",
      line: 7,
      before: "      - run: ./node_modules/.bin/jest --passWithNoTests",
      after: "      - run: ./node_modules/.bin/vitest run --passWithNoTests",
      coverage: false,
    },
    {
      file: ".github/workflows/local-binaries.yaml",
      line: 8,
      before: "      - run: node_modules/.bin/jest --coverage --ci",
      after: "      - run: node_modules/.bin/vitest run --coverage",
      coverage: true,
    },
    {
      file: ".github/workflows/local-binaries.yaml",
      line: 9,
      before: "      - run: 'jest --silent' # single quotes stay",
      after: "      - run: 'vitest run --silent' # single quotes stay",
      coverage: false,
    },
    {
      file: packageTestFile,
      line: 7,
      before: "      - run: yarn test --runInBand",
      after: "      - run: yarn test",
      coverage: false,
    },
    {
      file: packageTestFile,
      line: 8,
      before: "      - run: npm test -- --ci --coverage",
      after: "      - run: npm test -- --coverage",
      coverage: true,
    },
    {
      file: packageTestFile,
      line: 9,
      before: "      - run: npm test -- --runInBand",
      after: "      - run: npm test",
      coverage: false,
    },
    {
      file: packageTestFile,
      line: 10,
      before: "      - run: pnpm test -i --coverage",
      after: "      - run: pnpm test --coverage",
      coverage: true,
    },
  ];
  unrewritten = [
    "      - run: npx jest --runInBand",
    "      - run: npx jest --watch",
    "      - run: npx jest -t foo",
    "      - run: CI=true npx jest",
    "      - run: npx jest && echo",
    "      - run: |",
    "      - run: npm test",
    "      - run: ${{ matrix.cmd }}",
    "      - run: yarn test --coverage",
    "      - run: yarn test --runInBand --watch",
  ];

  fs.writeFileSync(
    path.join(work, "package.json"),
    `${JSON.stringify(
      {
        scripts: {
          test: "node scripts/test.js",
        },
      },
      null,
      2,
    )}\n`,
  );
  nonJestRewrites = await workflowJestRewrites(work);
  fs.writeFileSync(path.join(work, "package.json"), jestPackageJson);

  if (rewrites.length > 0) {
    const first = rewrites[0];
    target = path.join(work, first.file);
    original = originals.get(first.file);
    changed = replaceLines(original, [{ ...first, after: `${first.before} ` }]);
    fs.writeFileSync(target, changed);
    refused = false;
    try {
      await applyWorkflowRewrites(work, rewrites);
    } catch (error) {
      refused = error instanceof Error && error.name === "Refusal";
    }
    refusedContent = fs.readFileSync(target, "utf8");
    fs.writeFileSync(target, original);
  }

  await applyWorkflowRewrites(work, rewrites);

  ciRows = await findCiProblems(work, undefined, {
    coveragePlanned: true,
  });
  packageTestRows = ciRows.filter((row) => row.file === packageTestFile);

  const writeCoexistRepo = (name) => {
    const root = path.join(work, name);
    fs.mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), "{}\n");
    const workflows = {
      "exact.yml":
        "node --experimental-vm-modules node_modules/jest/bin/jest.js --config jest.e2e.config.cjs",
      "dot.yml":
        "node --experimental-vm-modules node_modules/jest/bin/jest.js --config ./jest.e2e.config.cjs",
      "short.yml":
        "node --experimental-vm-modules node_modules/jest/bin/jest.js -c ./jest.e2e.config.cjs",
      "equals.yml":
        "node --experimental-vm-modules node_modules/jest/bin/jest.js --config=./jest.e2e.config.cjs",
      "primary.yml":
        "node --experimental-vm-modules node_modules/jest/bin/jest.js --config jest.config.cjs",
      "plain.yml": "npx jest",
    };
    for (const [file, command] of Object.entries(workflows)) {
      fs.writeFileSync(
        path.join(root, ".github/workflows", file),
        [
          "name: coexist",
          "on: push",
          "jobs:",
          "  test:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          `      - run: ${command}`,
          "",
        ].join("\n"),
      );
    }
    return root;
  };
  const coexistOptions = {
    jestCoexist: {
      secondaryScript: "test:e2e",
      secondaryCommand: "jest --config jest.e2e.config.cjs",
      secondaryConfig: "jest.e2e.config.cjs",
      primaryConfig: "jest.config.cjs",
    },
  };
  coexistRows = await findCiProblems(
    writeCoexistRepo("coexist-cases"),
    undefined,
    coexistOptions,
  );
  noCoexistRows = await findCiProblems(writeCoexistRepo("no-coexist-case"));
});

afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

test("workflow-rewrites: the unrewritten coverage=false step halts", () => {
  assert.ok(
    unrewrittenCiRows.some(
      (row) =>
        row.file === ".github/workflows/tests.yml" &&
        row.reason === coverageOffHalt,
    ),
    `expected the unrewritten coverage=false step to halt, got ${JSON.stringify(unrewrittenCiRows)}`,
  );
});

test("workflow-rewrites: the rewrite count matches the expected rows", () => {
  assert.equal(
    rewrites.length,
    expected.length,
    `expected ${String(expected.length)} rewrites, got ${String(rewrites.length)}: ${JSON.stringify(rewrites)}`,
  );
});

test("workflow-rewrites: package test commands are not rewritten for a non-Jest test script", () => {
  assert.ok(
    !nonJestRewrites.some((rewrite) => rewrite.file === packageTestFile),
    "package test commands were rewritten for a non-Jest test script",
  );
});

test("workflow-rewrites: the kept coexist secondary config does not halt", () => {
  for (const file of [
    ".github/workflows/exact.yml",
    ".github/workflows/dot.yml",
    ".github/workflows/short.yml",
    ".github/workflows/equals.yml",
  ]) {
    assert.equal(
      coexistRows.filter((row) => row.file === file).length,
      0,
      `expected no halt for ${file}, got ${JSON.stringify(coexistRows)}`,
    );
  }
});

test("workflow-rewrites: a plain direct Jest step still halts in coexist mode", () => {
  assert.ok(
    coexistRows.some(
      (row) =>
        row.file === ".github/workflows/plain.yml" &&
        row.reason.includes("runs Jest directly (npx jest)"),
    ),
    `expected the plain direct Jest step to halt, got ${JSON.stringify(coexistRows)}`,
  );
});

test("workflow-rewrites: the primary config still halts in coexist mode", () => {
  assert.ok(
    coexistRows.some(
      (row) =>
        row.file === ".github/workflows/primary.yml" &&
        row.reason.includes("runs Jest directly"),
    ),
    `expected the primary config step to halt, got ${JSON.stringify(coexistRows)}`,
  );
});

test("workflow-rewrites: the secondary config halts without a coexist plan", () => {
  assert.ok(
    noCoexistRows.some((row) => row.reason.includes("runs Jest directly")),
    `expected the secondary config step to halt without coexist, got ${JSON.stringify(noCoexistRows)}`,
  );
});

test("workflow-rewrites: applyWorkflowRewrites refuses a changed line", () => {
  assert.ok(refused, "applyWorkflowRewrites did not refuse a changed line");
});

test("workflow-rewrites: applyWorkflowRewrites leaves the file unchanged after refusing", () => {
  assert.equal(
    refusedContent,
    changed,
    "applyWorkflowRewrites wrote despite refusing",
  );
});

test("workflow-rewrites: no CI problems are reported in the package test workflow", () => {
  assert.equal(
    packageTestRows.length,
    0,
    `expected no CI problems in ${packageTestFile}, got ${JSON.stringify(packageTestRows)}`,
  );
});

test("workflow-rewrites: the rewritten coverage=false step does not halt", () => {
  assert.ok(
    !ciRows.some(
      (row) =>
        row.file === ".github/workflows/tests.yml" &&
        row.reason === coverageOffHalt,
    ),
    `rewritten coverage=false step still halts: ${JSON.stringify(ciRows)}`,
  );
});

test("workflow-rewrites: every expected rewrite matches", () => {
  for (const want of expected) {
    const got = byKey.get(rewriteKey(want));
    assert.deepEqual(
      got,
      want,
      `rewrite mismatch at ${rewriteKey(want)}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`,
    );
  }
});

test("workflow-rewrites: unrewritten lines stay unrewritten", () => {
  for (const line of unrewritten) {
    assert.ok(
      !rewrites.some((rewrite) => rewrite.before === line),
      `line should not be rewritten: ${line}`,
    );
  }
});

test("workflow-rewrites: only the rewritten lines change", () => {
  for (const file of workflowFiles) {
    const original = originals.get(file);
    const fileRewrites = rewrites.filter((rewrite) => rewrite.file === file);
    const expectedText = replaceLines(original, fileRewrites);
    assert.equal(
      fs.readFileSync(path.join(work, file), "utf8"),
      expectedText,
      `${file} changed outside the rewritten lines`,
    );
  }
});
