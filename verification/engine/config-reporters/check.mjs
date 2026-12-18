import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

let base;
let repoIndex = 0;
let junit;
let tuple;
let packageOptions;
let dropped;
let summary;
let githubActions;
let conflictRefusal;
let uniqueRefusal;

function writeRepo(label, reporters, options = {}) {
  repoIndex += 1;
  const work = path.join(base, `case-${String(repoIndex)}`);
  fs.mkdirSync(path.join(work, "src", "__tests__"), { recursive: true });
  fs.writeFileSync(path.join(work, "src", "__tests__", "example.test.ts"), "");
  fs.writeFileSync(
    path.join(work, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { types: ["jest"], noEmit: true } }, null, 2)}\n`,
  );
  const packageJson = {
    name: `config-reporters-${String(repoIndex)}`,
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: {
      test: options.testScript ?? "jest",
    },
    devDependencies: {
      "@types/jest": "29.5.14",
      jest: "29.7.0",
      "ts-jest": "29.1.2",
      typescript: "5.5.4",
    },
    jest: {
      testEnvironment: "node",
      testMatch: ["**/__tests__/**/*.test.ts"],
      reporters,
    },
  };
  if (options.junitBlock !== undefined) {
    packageJson["jest-junit"] = options.junitBlock;
  }
  fs.writeFileSync(
    path.join(work, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
  );
  return work;
}

async function plan(repo) {
  try {
    return { plan: await planMigration(repo), refusal: null };
  } catch (error) {
    return {
      plan: null,
      refusal: error instanceof Error ? error.message : String(error),
    };
  }
}

async function readPackage(repo) {
  return JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
}

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-config-reporters-")),
  );
  {
    const repo = writeRepo("junit", ["default", "jest-junit"]);
    const { plan: migration, refusal } = await plan(repo);
    const result = await applyDeterministic(repo, migration);
    junit = {
      plan: migration,
      refusal,
      result,
      config: fs.readFileSync(path.join(repo, "vitest.config.mjs"), "utf8"),
      packageJson: await readPackage(repo),
    };
  }
  {
    const repo = writeRepo(
      "tuple-options",
      [["jest-junit", { outputDirectory: "reports", outputName: "tests.xml" }]],
      { junitBlock: { outputDirectory: "package", outputName: "package.xml" } },
    );
    tuple = { ...(await plan(repo)) };
  }
  {
    const repo = writeRepo("package-options", ["jest-junit"], {
      junitBlock: {
        outputDirectory: "<rootDir>/reports",
        outputName: "package.xml",
      },
    });
    packageOptions = { ...(await plan(repo)) };
  }
  {
    const repo = writeRepo("dropped", ["default", "jest-silent-reporter"]);
    const { plan: migration, refusal } = await plan(repo);
    const result = await applyDeterministic(repo, migration);
    dropped = {
      plan: migration,
      refusal,
      result,
      config: fs.readFileSync(path.join(repo, "vitest.config.mjs"), "utf8"),
    };
  }
  {
    const repo = writeRepo("summary", ["default", "summary"]);
    summary = { ...(await plan(repo)) };
  }
  {
    const repo = writeRepo("github-actions", ["default", "github-actions"]);
    githubActions = { ...(await plan(repo)) };
  }
  {
    const repo = writeRepo("conflict", ["default"], {
      testScript: "jest --reporters=default",
    });
    conflictRefusal = (await plan(repo)).refusal;
  }
  {
    const repo = writeRepo("unique", [
      ["jest-junit", { uniqueOutputName: true }],
    ]);
    uniqueRefusal = (await plan(repo)).refusal;
  }
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("config-reporters: jest-junit planning translates reporters and output", () => {
  assert.equal(
    junit.refusal,
    null,
    `junit: unexpected refusal ${junit.refusal}`,
  );
  assert.deepEqual(
    junit.plan?.vitestReporters,
    ["default", "junit"],
    "junit reporters",
  );
  assert.equal(
    junit.plan?.testCommand.junitOutputFile,
    "junit.xml",
    "junit output",
  );
});

test("config-reporters: jest-junit generated config emits reporters and outputFile", () => {
  assert.ok(
    junit.config.includes(
      'reporters: [\n      "default",\n      "junit",\n    ],',
    ),
    "junit: generated config does not emit the reporters",
  );
  assert.ok(
    junit.config.includes('outputFile: {\n      junit: "junit.xml",\n    },'),
    "junit: generated config does not emit outputFile",
  );
});

test("config-reporters: jest-junit package is removed without notices", () => {
  assert.ok(
    !Object.prototype.hasOwnProperty.call(
      junit.packageJson.devDependencies ?? {},
      "jest-junit",
    ),
    "junit: jest-junit stayed in package.json",
  );
  assert.deepEqual(junit.result.notices, [], "junit notices");
});

test("config-reporters: tuple options win over the package block", () => {
  assert.equal(
    tuple.refusal,
    null,
    `tuple options: unexpected refusal ${tuple.refusal}`,
  );
  assert.deepEqual(tuple.plan?.vitestReporters, ["junit"], "tuple reporters");
  assert.equal(
    tuple.plan?.testCommand.junitOutputFile,
    "reports/tests.xml",
    "tuple options do not win over the package block",
  );
});

test("config-reporters: package block options choose the output file", () => {
  assert.equal(
    packageOptions.refusal,
    null,
    `package options: unexpected refusal ${packageOptions.refusal}`,
  );
  assert.equal(
    packageOptions.plan?.testCommand.junitOutputFile,
    "reports/package.xml",
    "package block output",
  );
});

test("config-reporters: a silent reporter is dropped with a notice", () => {
  assert.equal(
    dropped.refusal,
    null,
    `dropped: unexpected refusal ${dropped.refusal}`,
  );
  assert.equal(dropped.plan?.vitestReporters, undefined, "dropped reporters");
  assert.deepEqual(
    dropped.plan?.reporterNotices,
    [
      "Jest reporter jest-silent-reporter has no Vitest equivalent and was dropped.",
    ],
    "dropped notice",
  );
});

test("config-reporters: a dropped reporter emits the notice and no reporters config", () => {
  assert.deepEqual(
    dropped.result.notices,
    dropped.plan?.reporterNotices,
    "migration notices",
  );
  assert.ok(
    !dropped.config.includes("reporters:"),
    "dropped: config emits reporters",
  );
});

test("config-reporters: the summary reporter is dropped silently", () => {
  assert.equal(
    summary.refusal,
    null,
    `summary: unexpected refusal ${summary.refusal}`,
  );
  assert.equal(summary.plan?.vitestReporters, undefined, "summary reporters");
  assert.equal(
    summary.plan?.reporterNotices,
    undefined,
    "summary is not silent",
  );
});

test("config-reporters: github-actions reporter is preserved", () => {
  assert.equal(
    githubActions.refusal,
    null,
    `github-actions: unexpected refusal ${githubActions.refusal}`,
  );
  assert.deepEqual(
    githubActions.plan?.vitestReporters,
    ["default", "github-actions"],
    "github-actions reporters",
  );
});

test("config-reporters: script reporters conflict refuses planning", () => {
  assert.equal(
    conflictRefusal,
    'unsupported jest-junit configuration: Jest config key "reporters" conflicts with script reporters',
    "script conflict refusal",
  );
});

test("config-reporters: uniqueOutputName refuses planning", () => {
  assert.equal(
    uniqueRefusal,
    'unsupported jest-junit configuration: uniqueOutputName must be absent, false, or "false"',
    "uniqueOutputName refusal",
  );
});
