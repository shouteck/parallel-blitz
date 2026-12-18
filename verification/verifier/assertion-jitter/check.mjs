import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { compareAssertionCounts } from "../../../dist/verifier/assertion-counts.js";

const key = JSON.stringify([
  "test/tcp-transport.test.ts",
  ["tcp-transport"],
  "onError fires on socket error",
]);
const label =
  "test/tcp-transport.test.ts > tcp-transport > onError fires on socket error";
const summarize = (result) =>
  JSON.stringify({
    problems: result.problems,
    zero: result.zero,
    varying: result.varying,
    gained: result.gained,
  });
const compare = (jestCounts, vitestCount, passedInBoth) =>
  compareAssertionCounts({
    jest: jestCounts.map((count) => new Map([[key, count]])),
    vitest: new Map([[key, vitestCount]]),
    concurrentFiles: new Set(),
    ...(passedInBoth === undefined ? {} : { passedInBoth }),
  });
const compareConcurrent = (jestCounts, vitestCount, passedInBoth) =>
  compareAssertionCounts({
    jest: jestCounts.map((count) => new Map([[key, count]])),
    vitest: new Map([[key, vitestCount]]),
    concurrentFiles: new Set(["test/tcp-transport.test.ts"]),
    ...(passedInBoth === undefined ? {} : { passedInBoth }),
  });

let caseA;
let caseB;
let caseC;
let caseD;
let caseE;
let caseF;
let caseG;
let caseH;
let caseI;
let caseJ;
let caseK;
let caseL;
let caseM;

beforeAll(() => {
  caseA = compare([0, 1, 0], 0);
  caseB = compare([0, 1, 0], 1);
  caseC = compare([0, 1, 0], 2);
  caseD = compare([2, 2, 2], 0);
  caseE = compare([0, 0, 0], 0);
  caseF = compare([0, 0, 0], 1, new Set([key]));
  caseG = compare([0, 0, 0], 1, new Set());
  caseH = compare([0, 0, 0], 1);
  caseI = compare([1, 1, 1], 0, new Set([key]));
  caseJ = compare([2, 2, 2], 3, new Set([key]));
  caseK = compareConcurrent([0, 0, 0], 1, new Set([key]));
  caseL = compare([582, 536, 566], 551);
  caseM = compare([582, 536, 566], 0);
});

test("assertion-jitter: (a) varying Jest counts pass comparison", () => {
  assert.equal(
    caseA.problems.length,
    0,
    `(a) expected no problems, got ${summarize(caseA)}`,
  );
});
test("assertion-jitter: (a) varying Jest counts are labeled varying", () => {
  assert.ok(
    caseA.varying.includes(label),
    `(a) expected label in varying, got ${summarize(caseA)}`,
  );
});
test("assertion-jitter: (b) varying Jest counts matching Vitest pass comparison", () => {
  assert.equal(
    caseB.problems.length,
    0,
    `(b) expected no problems, got ${summarize(caseB)}`,
  );
});
test("assertion-jitter: (c) a varying test is not compared by count", () => {
  assert.ok(
    caseC.problems.length === 0 && caseC.varying.includes(label),
    `(c) expected no problems and a varying label, got ${summarize(caseC)}`,
  );
});
test("assertion-jitter: (d) equal Jest counts differing from Vitest are a mismatch", () => {
  assert.ok(
    caseD.problems.length === 1 &&
      caseD.problems[0] === `${label}: 2 assertions ran in Jest, 0 in Vitest`,
    `(d) expected one equal-counts problem, got ${summarize(caseD)}`,
  );
});
test("assertion-jitter: (e) equal zero counts pass comparison", () => {
  assert.equal(
    caseE.problems.length,
    0,
    `(e) expected no problems, got ${summarize(caseE)}`,
  );
});
test("assertion-jitter: (e) equal zero counts are labeled zero", () => {
  assert.ok(
    caseE.zero.includes(label),
    `(e) expected label in zero, got ${summarize(caseE)}`,
  );
});
test("assertion-jitter: (f) a Vitest gain for a test passing in both passes comparison", () => {
  assert.equal(
    caseF.problems.length,
    0,
    `(f) expected no problems, got ${summarize(caseF)}`,
  );
});
test("assertion-jitter: (f) a Vitest gain is labeled gained", () => {
  assert.ok(
    caseF.gained.includes(label),
    `(f) expected label in gained, got ${summarize(caseF)}`,
  );
});
test("assertion-jitter: (f) a Vitest gain has no zero or varying labels", () => {
  assert.ok(
    caseF.varying.length === 0 && caseF.zero.length === 0,
    `(f) expected no zero or varying labels, got ${summarize(caseF)}`,
  );
});
test("assertion-jitter: (g) a zero-to-one count is a problem without a passing test", () => {
  assert.ok(
    caseG.problems.length === 1 &&
      caseG.problems[0] === `${label}: 0 assertions ran in Jest, 1 in Vitest`,
    `(g) expected one zero-to-one problem, got ${summarize(caseG)}`,
  );
});
test("assertion-jitter: (g) a failing zero-to-one count is not gained", () => {
  assert.equal(
    caseG.gained.length,
    0,
    `(g) expected no gained labels, got ${summarize(caseG)}`,
  );
});
test("assertion-jitter: (h) a zero-to-one count is a problem without pass status", () => {
  assert.ok(
    caseH.problems.length === 1 &&
      caseH.problems[0] === `${label}: 0 assertions ran in Jest, 1 in Vitest`,
    `(h) expected one zero-to-one problem without passedInBoth, got ${summarize(caseH)}`,
  );
});
test("assertion-jitter: (i) a one-to-zero count is a problem", () => {
  assert.ok(
    caseI.problems.length === 1 &&
      caseI.problems[0] === `${label}: 1 assertions ran in Jest, 0 in Vitest`,
    `(i) expected one one-to-zero problem, got ${summarize(caseI)}`,
  );
});
test("assertion-jitter: (i) a one-to-zero count is not gained", () => {
  assert.equal(
    caseI.gained.length,
    0,
    `(i) expected no gained labels, got ${summarize(caseI)}`,
  );
});
test("assertion-jitter: (j) a two-to-three count is a problem", () => {
  assert.ok(
    caseJ.problems.length === 1 &&
      caseJ.problems[0] === `${label}: 2 assertions ran in Jest, 3 in Vitest`,
    `(j) expected one two-to-three problem, got ${summarize(caseJ)}`,
  );
});
test("assertion-jitter: (k) a concurrent file compares as a file total", () => {
  assert.ok(
    caseK.problems.length === 1 &&
      caseK.problems[0] ===
        "test/tcp-transport.test.ts (concurrent tests, file total): 0 assertions ran in Jest, 1 in Vitest",
    `(k) expected one concurrent-total problem, got ${summarize(caseK)}`,
  );
});
test("assertion-jitter: (k) a concurrent file total gain is not gained", () => {
  assert.equal(
    caseK.gained.length,
    0,
    `(k) expected no gained labels, got ${summarize(caseK)}`,
  );
});
test("assertion-jitter: (l) a property test with a random count is not compared by count", () => {
  assert.ok(
    caseL.problems.length === 0 && caseL.varying.includes(label),
    `(l) expected no problems and a varying label, got ${summarize(caseL)}`,
  );
});
test("assertion-jitter: (m) a varying test that runs no assertions in Vitest is a problem", () => {
  assert.ok(
    caseM.problems.length === 1 &&
      caseM.problems[0] ===
        `${label}: 582, 536, 566 assertions ran in Jest, 0 in Vitest`,
    `(m) expected one problem, got ${summarize(caseM)}`,
  );
});
