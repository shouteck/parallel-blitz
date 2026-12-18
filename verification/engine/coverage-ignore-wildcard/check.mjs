import fs from "node:fs";
import assert from "node:assert/strict";
import { test } from "vitest";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import picomatch from "picomatch";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

const fixtureInput = path.resolve(
  "verification/fixtures/f75-coverage-rootdir-ignore/input",
);

function jestConfig(pattern) {
  return `module.exports = {
  testEnvironment: "node",
  collectCoverageFrom: ["src/**/*.ts", "app.ts"],
  coverageDirectory: "coverage",
  coveragePathIgnorePatterns: [${JSON.stringify(pattern)}],
  transform: {
    "^.+\\.ts$": "ts-jest",
  },
};
`;
}

function writeCoverageRepo(root, label, pattern) {
  const repo = path.join(root, label);
  fs.cpSync(fixtureInput, repo, { recursive: true });
  fs.writeFileSync(path.join(repo, "jest.config.js"), jestConfig(pattern));
  return repo;
}

function installVitestConfigStub(repo) {
  const packageRoot = path.join(repo, "node_modules", "vitest");
  fs.mkdirSync(packageRoot, { recursive: true });
  fs.writeFileSync(
    path.join(packageRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "vitest",
        private: true,
        version: "0.0.0",
        type: "module",
        exports: { "./config": "./config.js" },
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(packageRoot, "config.js"),
    "export const configDefaults = {};\nexport const coverageConfigDefaults = { exclude: [] };\nexport function defineConfig(config) { return config; }\n",
  );
}

async function migratePattern(root, label, pattern) {
  const repo = writeCoverageRepo(root, label, pattern);
  const plan = await planMigration(repo, { ciCoverage: true });
  await applyDeterministic(repo, plan);
  const configText = fs.readFileSync(
    path.join(repo, "vitest.config.mjs"),
    "utf8",
  );
  test("coverage-ignore-wildcard: case 1 produces the expected migration behavior", () => {
    assert.ok(
      configText.includes(
        "      exclude: [\n        ...coverageConfigDefaults.exclude,\n",
      ),
      `${label}: generated vitest config does not preserve coverage default excludes`,
    );
  });
  installVitestConfigStub(repo);
  const imported = await import(
    pathToFileURL(path.join(repo, "vitest.config.mjs")).href
  );
  const exclude = imported.default?.test?.coverage?.exclude;
  test("coverage-ignore-wildcard: case 2 produces the expected migration behavior", () => {
    assert.ok(
      Array.isArray(exclude),
      `${label}: generated vitest config has no coverage exclude array`,
    );
  });
  return Array.isArray(exclude) ? exclude : [];
}

function assertArrayEquals(actual, expected, label) {
  test("coverage-ignore-wildcard: case 3 produces the expected migration behavior", () => {
    assert.ok(
      JSON.stringify(actual) === JSON.stringify(expected),
      `${label}: expected exclude ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  });
}

function matchesAny(patterns, candidate) {
  return patterns.some((pattern) =>
    picomatch(pattern, { dot: true })(candidate),
  );
}

function assertMatches(patterns, cases, label) {
  for (const [candidate, expected] of cases) {
    const actual = matchesAny(patterns, candidate);
    test("coverage-ignore-wildcard: case 4 produces the expected migration behavior", () => {
      assert.ok(
        actual === expected,
        `${label}: expected ${candidate} match ${String(expected)}, got ${String(actual)}`,
      );
    });
  }
}

async function expectLeftOut(root, label, pattern) {
  const repo = writeCoverageRepo(root, label, pattern);
  const plan = await planMigration(repo, { ciCoverage: true });
  const gaps = (plan.configGaps ?? []).map(
    (gap) => `${gap.setting}: ${gap.reason}`,
  );
  const expected = `coveragePathIgnorePatterns ${JSON.stringify(pattern)}: no equivalent coverage exclude glob`;
  test(`coverage-ignore-wildcard: ${label} is left out of the Vitest config`, () => {
    assert.deepEqual(gaps, [expected], label);
  });
}

try {
  const tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-coverage-ignore-wildcard-")),
  );
  const unanchoredExclude = await migratePattern(
    tempRoot,
    "wildcard-file",
    "<rootDir>/.*/index.ts",
  );
  assertArrayEquals(
    unanchoredExclude,
    ["*/**/index.ts*", "*/**/index.ts*/**"],
    "wildcard file",
  );
  assertMatches(
    unanchoredExclude,
    [
      ["src/index.ts", true],
      ["src/macOS/index.ts", true],
      ["src/macOS/VoiceOver/index.ts", true],
      ["src/a/b/index.ts", true],
      ["index.ts", false],
      ["src/foo.ts", false],
    ],
    "wildcard file",
  );

  const relativeExclude = await migratePattern(
    tempRoot,
    "relative-file",
    "src/obsidianUtils.ts",
  );
  assertArrayEquals(
    relativeExclude,
    ["**/*src/obsidianUtils.ts*", "**/*src/obsidianUtils.ts*/**"],
    "relative file",
  );

  const directoryExclude = await migratePattern(
    tempRoot,
    "wildcard-directory",
    "<rootDir>/.*/__fixtures__/",
  );
  assertArrayEquals(
    directoryExclude,
    ["*/**/__fixtures__/**"],
    "wildcard directory",
  );
  assertMatches(
    directoryExclude,
    [
      ["src/__fixtures__/input.ts", true],
      ["src/a/__fixtures__/input.ts", true],
      ["__fixtures__/input.ts", false],
    ],
    "wildcard directory",
  );

  const anchoredExclude = await migratePattern(
    tempRoot,
    "wildcard-anchored-file",
    "<rootDir>/.*/index.ts$",
  );
  assertArrayEquals(
    anchoredExclude,
    ["*/**/index.ts"],
    "wildcard anchored file",
  );
  assertMatches(
    anchoredExclude,
    [
      ["src/index.ts", true],
      ["src/macOS/index.ts", true],
      ["index.ts", false],
      ["src/index.ts.bak", false],
      ["src/index.ts/inside.ts", false],
    ],
    "wildcard anchored file",
  );

  const leftOutCases = [
    "<rootDir>/.*/../x",
    "<rootDir>/.*/(a|b)",
    "<rootDir>/(dist|lib)/",
    "<rootDir>/../x/",
    "src/(a|b).ts",
  ];
  for (const [index, pattern] of leftOutCases.entries()) {
    await expectLeftOut(tempRoot, `left-out-${String(index + 1)}`, pattern);
  }
} catch (error) {
  console.error(
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  process.exitCode = 1;
}
