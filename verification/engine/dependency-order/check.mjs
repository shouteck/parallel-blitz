import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { setDependencyInOrder } from "../../../dist/engine/index.js";

const assertKeys = (record, expected, label) => {
  assert.deepEqual(
    Object.keys(record),
    expected,
    `${label}: expected keys ${JSON.stringify(expected)}, got ${JSON.stringify(Object.keys(record))}`,
  );
};
let sortedVitest;
let sortedCoverage;
let unsorted;
let replacement;
let empty;
let identity;
let sameReference;
let scoped;
let uppercase;

beforeAll(() => {
  sortedVitest = { "@types/node": "1", eslint: "1", typescript: "1" };
  setDependencyInOrder(sortedVitest, "vitest", "2");
  sortedCoverage = { ...sortedVitest };
  setDependencyInOrder(sortedCoverage, "@vitest/coverage-v8", "2");
  unsorted = { typescript: "1", eslint: "1" };
  setDependencyInOrder(unsorted, "vitest", "2");
  replacement = { "@types/node": "1", eslint: "1", typescript: "1" };
  setDependencyInOrder(replacement, "eslint", "2");
  empty = {};
  setDependencyInOrder(empty, "vitest", "2");
  identity = { eslint: "1" };
  sameReference = identity;
  setDependencyInOrder(identity, "typescript", "2");
  scoped = { a: "1" };
  setDependencyInOrder(scoped, "@scope/x", "1");
  uppercase = { a: "1" };
  setDependencyInOrder(uppercase, "Z", "1");
});

test("dependency-order: vitest is appended after sorted production keys", () => {
  assertKeys(
    sortedVitest,
    ["@types/node", "eslint", "typescript", "vitest"],
    "sorted vitest",
  );
});
test("dependency-order: sorted vitest value is set", () => {
  assert.equal(sortedVitest.vitest, "2", "sorted vitest: value was not set");
});
test("dependency-order: coverage package is sorted before eslint", () => {
  assertKeys(
    sortedCoverage,
    ["@types/node", "@vitest/coverage-v8", "eslint", "typescript", "vitest"],
    "sorted coverage",
  );
});
test("dependency-order: sorted coverage value is set", () => {
  assert.equal(
    sortedCoverage["@vitest/coverage-v8"],
    "2",
    "sorted coverage: value was not set",
  );
});
test("dependency-order: vitest is appended to unsorted keys", () => {
  assertKeys(unsorted, ["typescript", "eslint", "vitest"], "unsorted vitest");
});
test("dependency-order: unsorted vitest value is set", () => {
  assert.equal(unsorted.vitest, "2", "unsorted vitest: value was not set");
});
test("dependency-order: replacing an existing key preserves key order", () => {
  assertKeys(
    replacement,
    ["@types/node", "eslint", "typescript"],
    "existing key",
  );
});
test("dependency-order: replacing an existing key updates its value", () => {
  assert.equal(
    replacement.eslint,
    "2",
    `existing key: expected value 2, got ${JSON.stringify(replacement.eslint)}`,
  );
});
test("dependency-order: an empty object gains only vitest", () => {
  assertKeys(empty, ["vitest"], "empty object");
});
test("dependency-order: empty object vitest value is set", () => {
  assert.equal(empty.vitest, "2", "empty object: value was not set");
});
test("dependency-order: the same object is mutated", () => {
  assert.ok(
    sameReference === identity && identity.typescript === "2",
    "identity: the same object was not mutated",
  );
});
test("dependency-order: scoped packages sort by code unit", () => {
  assertKeys(scoped, ["@scope/x", "a"], "code-unit scoped ordering");
});
test("dependency-order: uppercase packages sort by code unit", () => {
  assertKeys(uppercase, ["Z", "a"], "code-unit uppercase ordering");
});
