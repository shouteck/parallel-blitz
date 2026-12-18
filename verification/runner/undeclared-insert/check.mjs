import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { insertIntoDevDependencies } from "../../../dist/runner/undeclared.js";

const keyOrder = (text) => Object.keys(JSON.parse(text).devDependencies);
const dependencyRowCount = (text, name) =>
  text.match(new RegExp(`^\\s*"${name}"\\s*:`, "gm"))?.length ?? 0;
const dependencyRowIndex = (text, name) =>
  text
    .split("\n")
    .findIndex((line) => new RegExp(`^\\s*"${name}"\\s*:`).test(line));

const replacementBefore = `{
  "name": "replacement-case",
  "devDependencies": {
    "alpha": "1.0.0",
    "jsdom": "26.1.0",
    "zeta": "1.0.0"
  }
}
`;
const insertionBefore = `{
  "name": "insertion-case",
  "devDependencies": {
    "alpha": "1.0.0",
    "zeta": "1.0.0"
  }
}
`;
const insertionExpected = `{
  "name": "insertion-case",
  "devDependencies": {
    "alpha": "1.0.0",
    "jsdom": "^20.0.3",
    "zeta": "1.0.0"
  }
}
`;
let replaced;
let inserted;

beforeAll(async () => {
  replaced = insertIntoDevDependencies(replacementBefore, [
    { name: "jsdom", version: "20.0.3" },
  ]);
  inserted = insertIntoDevDependencies(insertionBefore, [
    { name: "jsdom", version: "20.0.3" },
  ]);
});

test("undeclared-insert: (a) keeps exactly one jsdom row", () => {
  assert.equal(
    dependencyRowCount(replaced, "jsdom"),
    1,
    `(a) expected exactly one jsdom row, got:\n${replaced}`,
  );
});

test("undeclared-insert: (a) writes jsdom ^20.0.3", () => {
  assert.equal(
    JSON.parse(replaced).devDependencies.jsdom,
    "^20.0.3",
    `(a) expected jsdom ^20.0.3, got ${JSON.stringify(JSON.parse(replaced).devDependencies.jsdom)}`,
  );
});

test("undeclared-insert: (a) keeps jsdom on its original row", () => {
  assert.equal(
    dependencyRowIndex(replaced, "jsdom"),
    dependencyRowIndex(replacementBefore, "jsdom"),
    `(a) jsdom moved from its original row:\n${replaced}`,
  );
});

test("undeclared-insert: (a) preserves the jsdom row shape", () => {
  assert.equal(
    replaced.split("\n")[dependencyRowIndex(replaced, "jsdom")],
    '    "jsdom": "^20.0.3",',
    `(a) jsdom row changed shape:\n${replaced}`,
  );
});

test("undeclared-insert: (a) preserves key order when replacing", () => {
  assert.deepEqual(
    keyOrder(replaced),
    keyOrder(replacementBefore),
    `(a) key order changed: before ${JSON.stringify(keyOrder(replacementBefore))}, after ${JSON.stringify(keyOrder(replaced))}`,
  );
});

test("undeclared-insert: (b) inserts jsdom in sorted order", () => {
  assert.equal(
    inserted,
    insertionExpected,
    `(b) sorted insertion changed:\n${inserted}`,
  );
});

test("undeclared-insert: (b) keeps sorted key order", () => {
  assert.deepEqual(
    keyOrder(inserted),
    ["alpha", "jsdom", "zeta"],
    `(b) sorted key order changed: ${JSON.stringify(keyOrder(inserted))}`,
  );
});
