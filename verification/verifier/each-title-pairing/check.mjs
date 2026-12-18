import assert from "node:assert/strict";
import { test, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareAssertionCounts } from "../../../dist/verifier/assertion-counts.js";
import {
  compareTestParityRows,
  repairEachTitleParity,
  testKey,
} from "../../../dist/verifier/index.js";
import { canonicalizeTitle } from "../../../dist/verifier/shared.js";

const file = "test/example.test.ts";
const work = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-each-title-pairing-")),
);
function makeRows(titles) {
  const ordinals = new Map();
  const keys = [];
  const tests = new Map();
  for (const title of titles) {
    const base = JSON.stringify([file, [], title]);
    const ordinal = ordinals.get(base) ?? 0;
    ordinals.set(base, ordinal + 1);
    const key = testKey({ file, ancestors: [], title, ordinal });
    keys.push(key);
    tests.set(key, "passed");
  }
  return { keys, tests };
}

function keyFor(title) {
  return testKey({ file, ancestors: [], title, ordinal: 0 });
}

function vitestEachString(value) {
  const quoted = `'${value}'`;
  return quoted.length > 40 ? `'${value.slice(0, 37)}…'` : quoted;
}

function eachNameSource(names) {
  return `test.each([
${names.map((name) => `  { name: ${JSON.stringify(name)} },`).join("\n")}
])("rejects $name", ({ name }) => {});
`;
}

function execWithSource(source) {
  return {
    run: async (req) => {
      if (req.argv[0] === "git" && req.argv.includes("show")) {
        return { code: 0, stdout: source, stderr: "", timedOut: false };
      }
      return {
        code: 1,
        stdout: "",
        stderr: `unexpected command: ${req.argv.join(" ")}`,
        timedOut: false,
      };
    },
  };
}

async function runRepair(source, jestTitles, vitestTitles) {
  fs.mkdirSync(path.join(work, "test"), { recursive: true });
  fs.writeFileSync(path.join(work, file), source);
  const jest = makeRows(jestTitles);
  const vitest = makeRows(vitestTitles);
  const initial = compareTestParityRows(jest.tests, vitest.tests);
  const result = await repairEachTitleParity({
    repoRoot: work,
    baseline: jest.tests,
    vitest: vitest.tests,
    agentWrites: [],
    exec: execWithSource(source),
    env: { env: {} },
    problems: initial,
  });
  return { initial, jest, result, vitest };
}

const case1Template = "preserves existing command arguments %j";
const case1Source = `test.each([
  [],
  [""],
  ["-d", "video.m3u8"],
  ["--download", "video.m3u8", "--live"],
  ["--help"],
  ["-h", "download"],
  ["--version"],
  ["help"],
  ["h"],
  ["version"],
  ["download"],
  ["d"],
  ["--live", "video.m3u8"],
  ["video.m3u8", "--help"],
  ["video.m3u8", "--version"],
  ["video.m3u8", "-d", "explicit.m3u8"],
  ["video.m3u8", "--download", "explicit.m3u8"],
])("preserves existing command arguments %j", (...args) => {});
`;
const case1Identical = [
  '""',
  '"-d"',
  '"--download"',
  '"--help"',
  '"-h"',
  '"--version"',
  '"help"',
  '"h"',
  '"version"',
  '"download"',
  '"d"',
  '"--live"',
  '"video.m3u8"',
  '"video.m3u8"',
  '"video.m3u8"',
  '"video.m3u8"',
].map((value) => `preserves existing command arguments ${value}`);
const case1JestTitles = [case1Template, ...case1Identical];
const case1VitestTitles = [
  "preserves existing command arguments undefined",
  ...case1Identical,
];

const case2Source = `test.each([
  { offset: -1, length: 1 },
  { offset: 0, length: 0 },
  { offset: Number.MAX_SAFE_INTEGER, length: 2 },
])("rejects an invalid download byte range $offset+$length before execution", async (byteRange) => {});
`;
const case2JestTitles = [
  "rejects an invalid download byte range -1+1 before execution",
  "rejects an invalid download byte range 0+0 before execution",
  "rejects an invalid download byte range 9007199254740991+2 before execution",
];
const case2VitestTitles = [
  "rejects an invalid download byte range -1+1 before execution",
  "rejects an invalid download byte range +0++0 before execution",
  "rejects an invalid download byte range 9007199254740991+2 before execution",
];

const case3Source = `test.each([
  [Infinity, false],
])("validates N value %p with key=%s", (value, key) => {});
test("plain original", () => {});
`;
const case3JestSpecial = "validates N value Infinity with key=false";
const case3VitestSpecial = "validates N value null with key=false";

async function assertUnpaired(name, source, jestTitle, vitestTitle) {
  const outcome = await runRepair(source, [jestTitle], [vitestTitle]);
  test("each-title-pairing: unpaired titles start with one missing and one added row", () => {
    assert.ok(
      outcome.initial.length === 2,
      `${name}: expected one missing and one added row before repair, got ${JSON.stringify(outcome.initial)}`,
    );
  });
  test("each-title-pairing: unpaired titles keep all parity problems", () => {
    assert.ok(
      outcome.result.problems.length === outcome.initial.length,
      `${name}: expected all parity problems to remain, got ${JSON.stringify(outcome.result.problems)}`,
    );
  });
  test("each-title-pairing: unpaired titles repair zero rows", () => {
    assert.ok(
      outcome.result.repairedRows === 0,
      `${name}: repaired ${String(outcome.result.repairedRows)} rows, expected 0`,
    );
  });
  test("each-title-pairing: unpaired titles pair zero rows", () => {
    assert.ok(
      outcome.result.pairedKeys.size === 0,
      `${name}: paired ${String(outcome.result.pairedKeys.size)} rows, expected 0`,
    );
  });
}

afterAll(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

try {
  const vitestStackTitle =
    "preserves mkvmerge process failures: Error: Executable could not be started";
  const jestStackTitle = `${vitestStackTitle}\n    at /abs/path/test/core/muxer/muxers.test.ts:89:9\n    at _dispatchDescribe (/abs/path/node_modules/jest-circus/build/utils.js:123:4)`;
  test("each-title-pairing: stack frames: Jest and Vitest Error titles produce the same key", () => {
    assert.ok(
      keyFor(jestStackTitle) === keyFor(vitestStackTitle),
      "stack frames: Jest and Vitest Error titles did not produce the same key",
    );
  });
  const crlfStackTitle = `${vitestStackTitle}\r\n\tat /abs/path/test/core/muxer/muxers.test.ts:89:9\r\n    at _dispatchDescribe (/abs/path/node_modules/jest-circus/build/utils.js:123:4)`;
  test("each-title-pairing: stack frames: CRLF frames are stripped", () => {
    assert.ok(
      keyFor(crlfStackTitle) === keyFor(vitestStackTitle),
      "stack frames: CRLF frames were not stripped",
    );
  });
  test("each-title-pairing: stack frames: a newline outside a frame canonicalizes as a space", () => {
    assert.ok(
      keyFor("a\nb") === keyFor("a b"),
      "stack frames: a newline not followed by a frame changed canonical form",
    );
  });
  const differentStackTitle =
    "preserves mkvmerge process failures: Error: Connection refused\n    at /abs/path/test/core/muxer/muxers.test.ts:89:9";
  test("each-title-pairing: stack frames: different Error messages produce different keys", () => {
    assert.ok(
      keyFor(jestStackTitle) !== keyFor(differentStackTitle),
      "stack frames: different Error messages produced the same key",
    );
  });
  const vitestErrorPropsTitle =
    "preserves mkvmerge process failures: ExecutableExitError: mkvmerge exited with code 2: Invalid input";
  const jestErrorPropsTitle = `${vitestErrorPropsTitle}\n    at /abs/test/core/muxer/muxers.test.ts:87:9\n    at _dispatchDescribe (/abs/node_modules/jest-circus/build/utils.js:123:4) {\n  command: 'mkvmerge',\n  exitCode: 2,\n  diagnostic: 'Invalid input'\n}`;
  test("each-title-pairing: error properties: Jest and Vitest Error titles produce the same key", () => {
    assert.ok(
      keyFor(jestErrorPropsTitle) === keyFor(vitestErrorPropsTitle),
      "error properties: Jest and Vitest Error titles did not produce the same key",
    );
  });
  const moreAfterBlock = `${jestErrorPropsTitle}\n and more`;
  const frameFreeMore = `${vitestErrorPropsTitle}\n and more`;
  test("each-title-pairing: error properties: text after the inspected block is preserved", () => {
    assert.ok(
      keyFor(moreAfterBlock) === keyFor(frameFreeMore) &&
        canonicalizeTitle(moreAfterBlock).includes(" and more"),
      "error properties: text after the inspected block was not preserved",
    );
  });
  test("each-title-pairing: error properties: a block without stack frames canonicalizes inline", () => {
    assert.ok(
      canonicalizeTitle("title {\n  a: 1\n}") === "title { a: 1 }",
      "error properties: a block without preceding stack frames changed canonical form",
    );
  });
  const case1 = await runRepair(
    case1Source,
    case1JestTitles,
    case1VitestTitles,
  );
  test("each-title-pairing: case 1 starts with one missing and one added row", () => {
    assert.ok(
      case1.initial.length === 2,
      `case 1: expected one missing and one added row before repair, got ${JSON.stringify(case1.initial)}`,
    );
  });
  test("each-title-pairing: case 1 repair resolves all parity problems", () => {
    assert.ok(
      case1.result.problems.length === 0,
      `case 1: expected no parity problems after repair, got ${JSON.stringify(case1.result.problems)}`,
    );
  });
  test("each-title-pairing: case 1 repairs one row", () => {
    assert.ok(
      case1.result.repairedRows === 1,
      `case 1: repaired ${String(case1.result.repairedRows)} rows, expected 1`,
    );
  });
  for (let index = 0; index < case1JestTitles.length; index += 1) {
    test("each-title-pairing: case 1 rows pair one to one", () => {
      assert.ok(
        case1.result.pairedKeys.get(case1.vitest.keys[index]) ===
          case1.jest.keys[index],
        `case 1: row ${String(index)} did not pair 1:1`,
      );
    });
  }

  const case2 = await runRepair(
    case2Source,
    case2JestTitles,
    case2VitestTitles,
  );
  test("each-title-pairing: case 2 starts with one missing and one added row", () => {
    assert.ok(
      case2.initial.length === 2,
      `case 2: expected one missing and one added row before repair, got ${JSON.stringify(case2.initial)}`,
    );
  });
  test("each-title-pairing: case 2 repair resolves all parity problems", () => {
    assert.ok(
      case2.result.problems.length === 0,
      `case 2: expected no parity problems after repair, got ${JSON.stringify(case2.result.problems)}`,
    );
  });
  test("each-title-pairing: case 2 repairs one row", () => {
    assert.ok(
      case2.result.repairedRows === 1,
      `case 2: repaired ${String(case2.result.repairedRows)} rows, expected 1`,
    );
  });
  for (const index of [0, 1, 2]) {
    test("each-title-pairing: case 2 rows pair one to one", () => {
      assert.ok(
        case2.result.pairedKeys.get(case2.vitest.keys[index]) ===
          case2.jest.keys[index],
        `case 2: row ${String(index)} did not pair 1:1`,
      );
    });
  }

  await assertUnpaired(
    "case 2 different values",
    case2Source,
    "rejects an invalid download byte range 1+0 before execution",
    "rejects an invalid download byte range +0++0 before execution",
  );
  await assertUnpaired(
    "case 1 non-undefined vitest value",
    case1Source,
    case1Template,
    'preserves existing command arguments "x"',
  );
  await assertUnpaired(
    "template without placeholders",
    'test.each([1])("plain title", () => {});\n',
    "plain title",
    "plain title changed",
  );
  await assertUnpaired(
    "unchanged %s different values",
    'test.each(["a"])("value %s", () => {});\n',
    "value a",
    "value b",
  );

  const case5Names = [
    "an initialization segment without a URI",
    "a relative initialization segment without a playlist URL",
    "an encryption key without a URI",
    "a media playlist without a URI",
    "a master playlist without a URI",
    "an initialization segment with an invalid URI",
    "a playlist URL with a very long initialization segment name",
  ];
  const case5 = await runRepair(
    eachNameSource(case5Names),
    case5Names.map((name) => `rejects ${name}`),
    case5Names.map((name) => `rejects ${vitestEachString(name)}`),
  );
  test("each-title-pairing: case 5 repair resolves all parity problems", () => {
    assert.ok(
      case5.result.problems.length === 0,
      `case 5: expected no parity problems after repair, got ${JSON.stringify(case5.result.problems)}`,
    );
  });
  test("each-title-pairing: case 5 repairs every row", () => {
    assert.ok(
      case5.result.repairedRows === case5Names.length,
      `case 5: repaired ${String(case5.result.repairedRows)} rows, expected ${String(case5Names.length)}`,
    );
  });
  for (let index = 0; index < case5Names.length; index += 1) {
    test("each-title-pairing: case 5 rows pair one to one", () => {
      assert.ok(
        case5.result.pairedKeys.get(case5.vitest.keys[index]) ===
          case5.jest.keys[index],
        `case 5: row ${String(index)} did not pair 1:1`,
      );
    });
  }

  const sharedTruncatedPrefix = "a shared initialization segment prefi";
  const ambiguousNames = [
    `${sharedTruncatedPrefix} one`,
    `${sharedTruncatedPrefix} two`,
  ];
  const ambiguous = await runRepair(
    eachNameSource(ambiguousNames),
    ambiguousNames.map((name) => `rejects ${name}`),
    ambiguousNames.map((name) => `rejects ${vitestEachString(name)}`),
  );
  test("each-title-pairing: ambiguous truncated values remain unpaired", () => {
    assert.ok(
      ambiguous.result.problems.length === ambiguous.initial.length &&
        ambiguous.result.repairedRows === 0 &&
        ambiguous.result.pairedKeys.size === 0,
      `ambiguous truncated values should not pair: ${JSON.stringify({ problems: ambiguous.result.problems, repairedRows: ambiguous.result.repairedRows, pairedKeys: [...ambiguous.result.pairedKeys] })}`,
    );
  });
  const overlappingNames = [
    "an initialization segment without a URI",
    "a media tag without a segment URI",
    "a relative initialization segment without a playlist URL",
  ];
  const percentEach = 'test.each(["a", "b"])("rejects %s", () => {});';
  const staticBetween = 'test("rejects SAMPLE-AES-CTR explicitly", () => {});';
  const nameEach = eachNameSource(overlappingNames).trimEnd();
  const percentJestTitles = ["rejects a", "rejects b"];
  const percentVitestTitles = ["rejects a", "rejects b"];
  const nameJestTitles = overlappingNames.map((name) => `rejects ${name}`);
  const nameVitestTitles = overlappingNames.map(
    (name) => `rejects ${vitestEachString(name)}`,
  );
  const overlappingCases = [
    {
      name: "overlapping templates percent first",
      source: `${percentEach}\n${staticBetween}\n${nameEach}\n`,
      jestTitles: [
        ...percentJestTitles,
        "rejects SAMPLE-AES-CTR explicitly",
        ...nameJestTitles,
      ],
      vitestTitles: [
        ...percentVitestTitles,
        "rejects SAMPLE-AES-CTR explicitly",
        ...nameVitestTitles,
      ],
    },
    {
      name: "overlapping templates names first",
      source: `${nameEach}\n${staticBetween}\n${percentEach}\n`,
      jestTitles: [
        ...nameJestTitles,
        "rejects SAMPLE-AES-CTR explicitly",
        ...percentJestTitles,
      ],
      vitestTitles: [
        ...nameVitestTitles,
        "rejects SAMPLE-AES-CTR explicitly",
        ...percentVitestTitles,
      ],
    },
  ];
  for (const overlapping of overlappingCases) {
    const outcome = await runRepair(
      overlapping.source,
      overlapping.jestTitles,
      overlapping.vitestTitles,
    );
    test("each-title-pairing: overlapping templates produce no parity problems", () => {
      assert.ok(
        outcome.result.problems.length === 0,
        `${overlapping.name}: expected no parity problems, got ${JSON.stringify(outcome.result.problems)}`,
      );
    });
    for (let index = 0; index < overlapping.jestTitles.length; index += 1) {
      test("each-title-pairing: overlapping template rows pair one to one", () => {
        assert.ok(
          outcome.result.pairedKeys.get(outcome.vitest.keys[index]) ===
            outcome.jest.keys[index],
          `${overlapping.name}: row ${String(index)} did not pair 1:1`,
        );
      });
    }
  }

  const unresolvedOverlapSource = `test.each(["unresolved value"])("rejects %s", () => {});
test.each([{ name: "unresolved value" }])("rejects $name", () => {});
test("static middle", () => {});
test("static tail", () => {});
`;
  const unresolvedJestTitles = [
    "static middle",
    "rejects unresolved value",
    "static tail",
  ];
  const unresolvedVitestTitles = [
    "static middle",
    "rejects 'unresolved value'",
    "static tail",
  ];
  const unresolvedOverlap = await runRepair(
    unresolvedOverlapSource,
    unresolvedJestTitles,
    unresolvedVitestTitles,
  );
  test("each-title-pairing: unresolved overlap keeps its parity problems", () => {
    assert.ok(
      unresolvedOverlap.result.problems.length ===
        unresolvedOverlap.initial.length,
      `unresolved overlap should remain reported: ${JSON.stringify(unresolvedOverlap.result.problems)}`,
    );
  });
  for (const index of [0, 2]) {
    test("each-title-pairing: unresolved overlap static rows pair after the dropped row", () => {
      assert.ok(
        unresolvedOverlap.result.pairedKeys.get(
          unresolvedOverlap.vitest.keys[index],
        ) === unresolvedOverlap.jest.keys[index],
        `unresolved overlap: static row ${String(index)} did not pair after the dropped row`,
      );
    });
  }

  const case3 = await runRepair(
    case3Source,
    [case3JestSpecial, "plain original"],
    [case3VitestSpecial, "plain original"],
  );
  test("each-title-pairing: case 3 calibration resolves all parity problems", () => {
    assert.ok(
      case3.result.problems.length === 0,
      `case 3: expected no parity problems after calibration, got ${JSON.stringify(case3.result.problems)}`,
    );
  });
  test("each-title-pairing: case 3 Infinity/null titles pair", () => {
    assert.ok(
      case3.result.pairedKeys.get(case3.vitest.keys[0]) === case3.jest.keys[0],
      "case 3: Infinity/null titles did not pair",
    );
  });
  const case3Notice = `title calibration: ${case3JestSpecial} ~ ${case3VitestSpecial}`;
  test("each-title-pairing: case 3 emits the calibration notice", () => {
    assert.ok(
      case3.result.notices.includes(case3Notice),
      `case 3: missing calibration notice in ${JSON.stringify(case3.result.notices)}`,
    );
  });
  const case3VitestCounts = new Map();
  for (const [key, count] of new Map([[case3.vitest.keys[0], 1]])) {
    case3VitestCounts.set(case3.result.pairedKeys.get(key) ?? key, count);
  }
  const case3Counts = compareAssertionCounts({
    jest: [new Map([[case3.jest.keys[0], 1]])],
    vitest: case3VitestCounts,
    concurrentFiles: new Set(),
    passedInBoth: new Set([case3.jest.keys[0]]),
  });
  test("each-title-pairing: case 3 assertion counts compare after calibration", () => {
    assert.ok(
      case3Counts.problems.length === 0,
      `case 3: assertion counts did not compare after calibration: ${JSON.stringify(case3Counts.problems)}`,
    );
  });
  const case4 = await runRepair(
    case3Source,
    [case3JestSpecial, "plain original"],
    [case3VitestSpecial, "plain renamed"],
  );
  test("each-title-pairing: case 4 real rename keeps its missing and added rows", () => {
    assert.ok(
      case4.result.problems.length === 2 &&
        case4.result.problems.some(
          (problem) =>
            problem.text.includes("missing-in-vitest") &&
            problem.text.includes("plain original"),
        ) &&
        case4.result.problems.some(
          (problem) =>
            problem.text.includes("added-in-vitest") &&
            problem.text.includes("plain renamed"),
        ),
      `case 4: real rename should keep its missing/added rows, got ${JSON.stringify(case4.result.problems)}`,
    );
  });
  test("each-title-pairing: case 4 calibration pairs only the calibrated row", () => {
    assert.ok(
      case4.result.pairedKeys.get(case4.vitest.keys[0]) ===
        case4.jest.keys[0] &&
        !case4.result.pairedKeys.has(case4.vitest.keys[1]),
      "case 4: calibration paired the wrong rows",
    );
  });

  const classSource = `class MercadoPagoError extends Error {}
test.each([[418, MercadoPagoError]])("status %i → %s", (status, Cls) => {});
`;
  const jestClassTitle =
    "status 418 → class MercadoPagoError extends Error { constructor(body) { var _a; this.body = body; } }";
  const vitestClassTitle =
    "status 418 → class MercadoPagoError extends Error { constructor(body) { this.body = body; } }";
  const classRows = await runRepair(
    classSource,
    [jestClassTitle],
    [vitestClassTitle],
  );
  test("each-title-pairing: same class rows with different compiled bodies pair", () => {
    assert.ok(
      classRows.result.problems.length === 0 &&
        classRows.result.pairedKeys.get(classRows.vitest.keys[0]) ===
          classRows.jest.keys[0],
      `class rows did not pair: ${JSON.stringify(classRows.result.problems)}`,
    );
  });
  const classVitestCounts = new Map();
  classVitestCounts.set(
    classRows.result.pairedKeys.get(classRows.vitest.keys[0]) ??
      classRows.vitest.keys[0],
    2,
  );
  const classCounts = compareAssertionCounts({
    jest: [new Map([[classRows.jest.keys[0], 2]])],
    vitest: classVitestCounts,
    concurrentFiles: new Set(),
    passedInBoth: new Set([classRows.jest.keys[0]]),
  });
  test("each-title-pairing: paired class rows compare assertion counts", () => {
    assert.ok(
      classCounts.problems.length === 0,
      `class row assertion counts did not compare: ${JSON.stringify(classCounts.problems)}`,
    );
  });
  await assertUnpaired(
    "different class names",
    classSource,
    "status 418 → class MercadoPagoError extends Error { constructor() { var a; } }",
    "status 418 → class OtherError extends Error { constructor() { var b; } }",
  );
  await assertUnpaired(
    "different plain strings",
    classSource,
    "status 418 → first plain value",
    "status 418 → second plain value",
  );
} catch (error) {
  fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
}
