// Proves floating assertion helper calls are detected and compared as file totals.
// Usage: node verification/verifier/floating-assertions/check.mjs (after `pnpm build`).
import assert from "node:assert/strict";
import { test } from "vitest";
import { floatingAssertionCalls } from "../../../dist/verifier/async-assertions.js";
import { compareAssertionCounts } from "../../../dist/verifier/assertion-counts.js";

const lineOf = (source, needle) =>
  source.slice(0, source.indexOf(needle)).split("\n").length;

const siblingHelper = `export const rawTest = async (sql, opts = {}) => {
  expect(await rawPretty(sql, opts)).toBe(sql);
};
`;
const sqlCstShape = [
  'import { rawTest } from "./test_utils";',
  'import dedent from "dedent";',
  'describe("comments", () => {',
  "  it(`formats comments between statements`, async () => {",
  "    rawTest(dedent`select 1`);",
  "  });",
  "});",
  "",
].join("\n");
test(`floating-assertions: ${String("sibling exported async helper")}`, () => {
  assert.deepEqual(
    floatingAssertionCalls("test/comments.test.ts", sqlCstShape, (spec) =>
      spec === "./test_utils.ts" ? siblingHelper : null,
    ),
    [lineOf(sqlCstShape, "rawTest(dedent")],
    `${String("sibling exported async helper")}: expected ${JSON.stringify([lineOf(sqlCstShape, "rawTest(dedent")])}, got ${JSON.stringify(
      floatingAssertionCalls("test/comments.test.ts", sqlCstShape, (spec) =>
        spec === "./test_utils.ts" ? siblingHelper : null,
      ),
    )}`,
  );
});
const aliasShape = sqlCstShape
  .replace(
    'import { rawTest } from "./test_utils";',
    'import { rawTest as runSql } from "./test_utils";',
  )
  .replace("rawTest(dedent", "runSql(dedent");
test(`floating-assertions: ${String("aliased named import")}`, () => {
  assert.deepEqual(
    floatingAssertionCalls("test/comments.test.ts", aliasShape, (spec) =>
      spec === "./test_utils.ts" ? siblingHelper : null,
    ),
    [lineOf(aliasShape, "runSql(dedent")],
    `${String("aliased named import")}: expected ${JSON.stringify([lineOf(aliasShape, "runSql(dedent")])}, got ${JSON.stringify(
      floatingAssertionCalls("test/comments.test.ts", aliasShape, (spec) =>
        spec === "./test_utils.ts" ? siblingHelper : null,
      ),
    )}`,
  );
});
const sameFile = [
  "async function rawTest(sql) {",
  "  expect(await rawPretty(sql)).toBe(sql);",
  "}",
  'test("t", async () => {',
  '  rawTest("select 1");',
  "});",
  "",
].join("\n");
test(`floating-assertions: ${String("same-file async helper")}`, () => {
  assert.deepEqual(
    floatingAssertionCalls("test/x.test.ts", sameFile, () => null),
    [lineOf(sameFile, 'rawTest("select 1")')],
    `${String("same-file async helper")}: expected ${JSON.stringify([lineOf(sameFile, 'rawTest("select 1")')])}, got ${JSON.stringify(floatingAssertionCalls("test/x.test.ts", sameFile, () => null))}`,
  );
});
const helperWithExpect = [
  "async function rawTest(sql) {",
  "  expect(await rawPretty(sql)).toBe(sql);",
  "}",
  'test("t", async () => {',
  "  @@CALL@@",
  "});",
  "",
].join("\n");
for (const [name, call] of [
  ["awaited helper", 'await rawTest("select 1");'],
  ["returned helper", 'return rawTest("select 1");'],
  ["voided helper", 'void rawTest("select 1");'],
]) {
  test(`floating-assertions: ${String(name)}`, () => {
    assert.deepEqual(
      floatingAssertionCalls(
        "test/x.test.ts",
        helperWithExpect.replace("@@CALL@@", call),
        () => null,
      ),
      [],
      `${String(name)}: expected ${JSON.stringify([])}, got ${JSON.stringify(
        floatingAssertionCalls(
          "test/x.test.ts",
          helperWithExpect.replace("@@CALL@@", call),
          () => null,
        ),
      )}`,
    );
  });
}

test(`floating-assertions: ${String("sync helper")}`, () => {
  assert.deepEqual(
    floatingAssertionCalls(
      "test/x.test.ts",
      helperWithExpect
        .replace("async function rawTest", "function rawTest")
        .replace("@@CALL@@", 'rawTest("select 1");'),
      () => null,
    ),
    [],
    `${String("sync helper")}: expected ${JSON.stringify([])}, got ${JSON.stringify(
      floatingAssertionCalls(
        "test/x.test.ts",
        helperWithExpect
          .replace("async function rawTest", "function rawTest")
          .replace("@@CALL@@", 'rawTest("select 1");'),
        () => null,
      ),
    )}`,
  );
});
test(`floating-assertions: ${String("async helper without expect")}`, () => {
  assert.deepEqual(
    floatingAssertionCalls(
      "test/x.test.ts",
      [
        "async function rawTest(sql) {",
        "  await rawPretty(sql);",
        "}",
        'test("t", async () => {',
        '  rawTest("select 1");',
        "});",
        "",
      ].join("\n"),
      () => null,
    ),
    [],
    `${String("async helper without expect")}: expected ${JSON.stringify([])}, got ${JSON.stringify(
      floatingAssertionCalls(
        "test/x.test.ts",
        [
          "async function rawTest(sql) {",
          "  await rawPretty(sql);",
          "}",
          'test("t", async () => {',
          '  rawTest("select 1");',
          "});",
          "",
        ].join("\n"),
        () => null,
      ),
    )}`,
  );
});
test(`floating-assertions: ${String("call inside nested function")}`, () => {
  assert.deepEqual(
    floatingAssertionCalls(
      "test/x.test.ts",
      [
        "async function rawTest(sql) {",
        "  expect(await rawPretty(sql)).toBe(sql);",
        "}",
        'test("t", async () => {',
        "  const nested = async () => {",
        '    rawTest("select 1");',
        "  };",
        "  await nested();",
        "});",
        "",
      ].join("\n"),
      () => null,
    ),
    [],
    `${String("call inside nested function")}: expected ${JSON.stringify([])}, got ${JSON.stringify(
      floatingAssertionCalls(
        "test/x.test.ts",
        [
          "async function rawTest(sql) {",
          "  expect(await rawPretty(sql)).toBe(sql);",
          "}",
          'test("t", async () => {',
          "  const nested = async () => {",
          '    rawTest("select 1");',
          "  };",
          "  await nested();",
          "});",
          "",
        ].join("\n"),
        () => null,
      ),
    )}`,
  );
});
test(`floating-assertions: ${String("non-relative import")}`, () => {
  assert.deepEqual(
    floatingAssertionCalls(
      "test/x.test.ts",
      sqlCstShape.replace('from "./test_utils"', 'from "test-utils"'),
      () => siblingHelper,
    ),
    [],
    `${String("non-relative import")}: expected ${JSON.stringify([])}, got ${JSON.stringify(
      floatingAssertionCalls(
        "test/x.test.ts",
        sqlCstShape.replace('from "./test_utils"', 'from "test-utils"'),
        () => siblingHelper,
      ),
    )}`,
  );
});
for (const [name, spec, sourceAt] of [
  ["extension fallback", "./helper", "./helper.tsx"],
  ["index fallback", "./helpers", "./helpers/index.ts"],
]) {
  const source = sqlCstShape.replace('from "./test_utils"', `from "${spec}"`);
  test(`floating-assertions: ${String(name)}`, () => {
    assert.deepEqual(
      floatingAssertionCalls("test/comments.test.ts", source, (candidate) =>
        candidate === sourceAt ? siblingHelper : null,
      ),
      [lineOf(source, "rawTest(dedent")],
      `${String(name)}: expected ${JSON.stringify([lineOf(source, "rawTest(dedent")])}, got ${JSON.stringify(
        floatingAssertionCalls("test/comments.test.ts", source, (candidate) =>
          candidate === sourceAt ? siblingHelper : null,
        ),
      )}`,
    );
  });
}

const countFile = "test/comments.test.ts";
const keyA = JSON.stringify([countFile, [], "first"]);
const keyB = JSON.stringify([countFile, [], "second"]);
const jestRuns = [
  new Map([
    [keyA, 2],
    [keyB, 0],
  ]),
  new Map([
    [keyA, 1],
    [keyB, 1],
  ]),
  new Map([
    [keyA, 0],
    [keyB, 2],
  ]),
];
const floatingFiles = new Map([[countFile, { calls: 5, firstLine: 61 }]]);
const passedInBoth = new Set([keyA, keyB]);
const floatingLabel = `${countFile} (5 floating assertion calls from line 61, file total)`;
const compareTotals = (vitestCounts, options = {}) =>
  compareAssertionCounts({
    jest: jestRuns,
    vitest: new Map([
      [keyA, vitestCounts[0]],
      [keyB, vitestCounts[1]],
    ]),
    concurrentFiles: options.concurrent ? new Set([countFile]) : new Set(),
    floatingFiles,
    passedInBoth:
      options.passedInBoth === undefined ? passedInBoth : options.passedInBoth,
  });

const matchingTotals = compareTotals([1, 1]);
test(`floating-assertions: ${String("per-test differences hidden when file totals match")}`, () => {
  assert.deepEqual(
    matchingTotals.problems,
    [],
    `${String("per-test differences hidden when file totals match")}: expected ${JSON.stringify([])}, got ${JSON.stringify(matchingTotals.problems)}`,
  );
});
test(`floating-assertions: ${String("equal totals have no floating note")}`, () => {
  assert.deepEqual(
    matchingTotals.notes,
    [],
    `${String("equal totals have no floating note")}: expected ${JSON.stringify([])}, got ${JSON.stringify(matchingTotals.notes)}`,
  );
});
const boundedGain = compareTotals([2, 1]);
test(`floating-assertions: ${String("bounded Vitest gain passes")}`, () => {
  assert.deepEqual(
    boundedGain.problems,
    [],
    `${String("bounded Vitest gain passes")}: expected ${JSON.stringify([])}, got ${JSON.stringify(boundedGain.problems)}`,
  );
});
test(`floating-assertions: ${String("bounded Vitest gain note")}`, () => {
  assert.deepEqual(
    boundedGain.notes,
    [
      `${countFile}: Vitest counted 1 floating assertions that Jest dropped (5 floating calls)`,
    ],
    `${String("bounded Vitest gain note")}: expected ${JSON.stringify([
      `${countFile}: Vitest counted 1 floating assertions that Jest dropped (5 floating calls)`,
    ])}, got ${JSON.stringify(boundedGain.notes)}`,
  );
});
const lostAssertion = compareTotals([1, 0]);
test(`floating-assertions: ${String("lower Vitest total fails")}`, () => {
  assert.deepEqual(
    lostAssertion.problems,
    [`${floatingLabel}: 2 assertions ran in Jest, 1 in Vitest`],
    `${String("lower Vitest total fails")}: expected ${JSON.stringify([`${floatingLabel}: 2 assertions ran in Jest, 1 in Vitest`])}, got ${JSON.stringify(lostAssertion.problems)}`,
  );
});
const excessiveGain = compareTotals([4, 4]);
test(`floating-assertions: ${String("gain above floating-call bound fails")}`, () => {
  assert.deepEqual(
    excessiveGain.problems,
    [`${floatingLabel}: 2 assertions ran in Jest, 8 in Vitest`],
    `${String("gain above floating-call bound fails")}: expected ${JSON.stringify([`${floatingLabel}: 2 assertions ran in Jest, 8 in Vitest`])}, got ${JSON.stringify(excessiveGain.problems)}`,
  );
});
const failingVitest = compareTotals([2, 1], {
  passedInBoth: new Set([keyA]),
});
test(`floating-assertions: ${String("bounded gain requires every test passed in both")}`, () => {
  assert.deepEqual(
    failingVitest.problems,
    [`${floatingLabel}: 2 assertions ran in Jest, 3 in Vitest`],
    `${String("bounded gain requires every test passed in both")}: expected ${JSON.stringify([`${floatingLabel}: 2 assertions ran in Jest, 3 in Vitest`])}, got ${JSON.stringify(failingVitest.problems)}`,
  );
});
const concurrentExact = compareTotals([2, 1], { concurrent: true });
test(`floating-assertions: ${String("concurrent files keep exact equality")}`, () => {
  assert.deepEqual(
    concurrentExact.problems,
    [
      `${countFile} (concurrent tests, file total): 2 assertions ran in Jest, 3 in Vitest`,
    ],
    `${String("concurrent files keep exact equality")}: expected ${JSON.stringify(
      [
        `${countFile} (concurrent tests, file total): 2 assertions ran in Jest, 3 in Vitest`,
      ],
    )}, got ${JSON.stringify(concurrentExact.problems)}`,
  );
});
