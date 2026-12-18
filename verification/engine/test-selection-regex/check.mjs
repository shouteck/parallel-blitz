import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import {
  assertExactTestSelection,
  testRegexGlobs,
  translateTestSelection,
} from "../../../dist/engine/internal/test-selection.js";
import { matchesGlob } from "../../../dist/engine/internal/glob.js";
const base = {
  source: "file",
  configPath: "jest.config.js",
  environment: "node",
  setupFiles: [],
  setupFilesAfterEnv: [],
  testMatch: [],
  testRegex: [],
  testPathIgnorePatterns: [],
  modulePathIgnorePatterns: [],
  roots: [],
  moduleFileExtensions: [],
  moduleDirectories: [],
  modulePaths: [],
  jestVersion: "30.0.0",
  moduleNameMapper: {},
  rootDir: "",
  usesGlobals: true,
  raw: {},
};
const refuses = (fn, label) => {
  try {
    fn();
    fail(`${label} did not refuse`);
  } catch (error) {
    assert.ok(
      String(error?.message ?? error).includes("can't be translated exactly"),
      `${label} refused incorrectly: ${error?.message ?? error}`,
    );
  }
};

let word;
let wordGlobs;
let wordConfig;
let typed;
let ignores;
let ignoreConfig;
let selection;
let excluded;
let files;
let sushiMatch;
let sushiConfig;
let sushiSelection;

beforeAll(async () => {
  word = String.raw`(/__tests__/.*|(\.|/)(test|spec))\.(m)?ts$`;

  wordGlobs = testRegexGlobs(word);
});

test("test-selection-regex: word-to-markdown regex translates to test globs", () => {
  assert.ok(
    wordGlobs.includes("**/*.test.mts") && wordGlobs.includes("**/*.spec.ts"),
    `word-to-markdown regex did not translate: ${JSON.stringify(wordGlobs)}`,
  );
});

test("test-selection-regex: types character-class regex translates to test globs", () => {
  wordConfig = { ...base, testRegex: [word], raw: { testRegex: true } };

  assertExactTestSelection(wordConfig, [
    "src/__tests__/a.ts",
    "src/x.test.ts",
    "src/x.spec.mts",
    "src/x.ts",
    "src/x.test.js",
  ]);

  typed = String.raw`(/__tests__/.*|(\.|/)(test|spec))\.(types\.)?[jt]sx?$`;

  assert.ok(
    testRegexGlobs(typed).length > 0,
    "types character-class regex did not translate",
  );
});

test("test-selection-regex: case 3 ignore alternations are present in exclude", () => {
  ignores = [
    "/node_modules/",
    "/src/__tests__/integration/(shop|user|merchant)/",
    "/src/__tests__/live/",
  ];

  ignoreConfig = {
    ...base,
    testPathIgnorePatterns: ignores,
    raw: { testPathIgnorePatterns: true },
  };

  selection = translateTestSelection(ignoreConfig);

  excluded = [
    "src/__tests__/integration/shop/a.test.ts",
    "src/__tests__/live/b.test.ts",
  ];

  files = [
    ...excluded,
    "src/__tests__/integration/other/c.test.ts",
    "src/a.test.ts",
  ];

  assertExactTestSelection(ignoreConfig, files);

  assert.ok(
    selection.exclude.includes("**/src/__tests__/integration/shop/**") &&
      selection.exclude.includes("**/src/__tests__/live/**"),
    `ignore alternations missing from exclude: ${JSON.stringify(selection.exclude)}`,
  );
});

test("test-selection-regex: testMatch alternation matches only test files", () => {
  sushiMatch = "**/test/**/*.test.(ts|js)";

  for (const [file, expected] of [
    ["test/a/b.test.ts", true],
    ["test/x.test.js", true],
    ["src/test/y.test.ts", true],
    ["test/z.test.tsx", false],
    ["test/z.spec.ts", false],
  ]) {
    assert.equal(
      matchesGlob(file, sushiMatch),
      expected,
      `${file} testMatch alternation expected ${String(expected)}`,
    );
  }
});

test("test-selection-regex: extglob alternation matches the TypeScript extension", () => {
  assert.equal(
    matchesGlob("x.ts", "x.@(ts|js)"),
    true,
    "extglob alternation changed behaviour",
  );
});

test("test-selection-regex: case 6 sushi include matches", () => {
  sushiConfig = {
    ...base,
    testMatch: [sushiMatch],
    moduleFileExtensions: ["js", "ts"],
    raw: { testMatch: true, moduleFileExtensions: true },
  };

  sushiSelection = translateTestSelection(sushiConfig);

  assert.ok(
    sushiSelection.include.length === 1 &&
      sushiSelection.include[0] === sushiMatch,
    `sushi include mismatch: ${JSON.stringify(sushiSelection.include)}`,
  );
});

test("test-selection-regex: case 7 matches the expected migration behavior", () => {
  assertExactTestSelection(sushiConfig, [
    "test/a/b.test.ts",
    "test/x.test.js",
    "src/test/y.test.ts",
    "test/z.test.tsx",
    "test/z.spec.ts",
  ]);

  refuses(() => testRegexGlobs(String.raw`x\.[a-z]sx?$`), "range class");
});

test("test-selection-regex: case 8 matches the expected migration behavior", () => {
  refuses(() => testRegexGlobs(String.raw`x(?!y)\.ts$`), "lookahead");
});

test("test-selection-regex: case 9 matches the expected migration behavior", () => {
  refuses(
    () =>
      translateTestSelection({
        ...base,
        testPathIgnorePatterns: ["foo+bar"],
        raw: { testPathIgnorePatterns: true },
      }),
    "ignore plus",
  );
});
