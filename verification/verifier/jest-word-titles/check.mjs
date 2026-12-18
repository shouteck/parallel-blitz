import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import { compareAssertionCounts } from "../../../dist/verifier/assertion-counts.js";
import {
  compareTestParityRows,
  extractTests,
  jestVitestTitleNotices,
} from "../../../dist/verifier/index.js";

const file = "test/example.test.ts";
let work;
function extract(ancestors, title) {
  return extractTests(work, {
    numTotalTests: 1,
    testResults: [
      {
        name: path.join(work, file),
        status: "passed",
        message: "",
        assertionResults: [
          {
            ancestorTitles: ancestors,
            title,
            status: "passed",
            numPassingAsserts: 1,
            failureMessages: [],
          },
        ],
      },
    ],
  });
}

let baseline;
let vitest;
let key;
let parity;
let notices;
let counts;
let hyphenBaseline;
let hyphenVitest;
let hyphenParity;
let hyphenNotices;

beforeAll(() => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-jest-word-titles-")),
  );
  baseline = extract(["test jest"], "works");
  vitest = extract(["test vitest"], "works");
  [key] = baseline.tests.keys();
  parity = compareTestParityRows(baseline.tests, vitest.tests);
  notices = jestVitestTitleNotices(baseline.tests, vitest.tests);
  counts = compareAssertionCounts({
    jest: [baseline.passingAsserts],
    vitest: vitest.passingAsserts,
    concurrentFiles: new Set(),
    passedInBoth: new Set([key]),
  });
  hyphenBaseline = extract([], "jest-dom works");
  hyphenVitest = extract([], "vitest-dom works");
  hyphenParity = compareTestParityRows(
    hyphenBaseline.tests,
    hyphenVitest.tests,
  );
  hyphenNotices = jestVitestTitleNotices(
    hyphenBaseline.tests,
    hyphenVitest.tests,
  );
});

afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

test("jest-word-titles: positive canonical keys match", () => {
  assert.ok(
    vitest.tests.has(key),
    `positive: canonical keys differ: ${JSON.stringify([...baseline.tests.keys(), ...vitest.tests.keys()])}`,
  );
});

test("jest-word-titles: positive parity rows pair", () => {
  assert.equal(
    parity.length,
    0,
    `positive: expected no parity problems, got ${JSON.stringify(parity)}`,
  );
});

test("jest-word-titles: positive jest/vitest notice is present", () => {
  assert.ok(
    notices.includes(
      "title calibration: test jest > works ~ test vitest > works",
    ),
    `positive: missing jest/vitest notice in ${JSON.stringify(notices)}`,
  );
});

test("jest-word-titles: positive assertion counts compare", () => {
  assert.equal(
    counts.problems.length,
    0,
    `positive: assertion counts did not compare: ${JSON.stringify(counts.problems)}`,
  );
});

test("jest-word-titles: negative hyphenated titles stay unpaired", () => {
  assert.equal(
    hyphenParity.length,
    2,
    `negative: expected jest-dom/vitest-dom rows to stay unpaired, got ${JSON.stringify(hyphenParity)}`,
  );
});

test("jest-word-titles: negative hyphenated titles have no notice", () => {
  assert.equal(
    hyphenNotices.length,
    0,
    "negative: unexpected notice for hyphenated titles",
  );
});
