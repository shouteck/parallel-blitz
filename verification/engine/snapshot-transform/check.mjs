import assert from "node:assert/strict";
import { test } from "vitest";
import { rewriteSnapshotWithTestIdentities } from "../../../dist/engine/internal/snapshot-transform.js";

const snapshot =
  '// Jest Snapshot v1, https://github.com/jestjs/jest/tree/main/packages/jest-snapshot\n\nexports[`a b 1`] = `\n"value"\n`;\n';

test("snapshot-transform: static template literal titles rewrite snapshot keys", () => {
  const source =
    'describe(`a`, () => {\n  test(`b`, () => {\n    expect("value").toMatchSnapshot();\n  });\n});\n';
  const result = rewriteSnapshotWithTestIdentities(snapshot, source);
  assert.deepEqual(result.blocked, []);
  assert.ok(
    result.out.includes("exports[`a > b 1`]"),
    `snapshot key was not rewritten:\n${result.out}`,
  );
});

test("snapshot-transform: template titles with expressions stay dynamic", () => {
  const source =
    'const x = "x";\ndescribe(`a ${x}`, () => {\n  test("b", () => {});\n});\n';
  const result = rewriteSnapshotWithTestIdentities(snapshot, source);
  assert.deepEqual(result.blocked, [
    "snapshot test file uses dynamic or .each test titles",
  ]);
  assert.equal(result.out, snapshot);
});

const dynamicSnapshot =
  "// Jest Snapshot v1, https://github.com/jestjs/jest/tree/main/packages/jest-snapshot\n\n" +
  'exports[`parseCommand [bash] cmd --flag value 1`] = `\n"one"\n`;\n\n' +
  'exports[`multi-shell whitespace escaping [bash] escaped space: cmd dir\\\\ name 1`] = `\n"two"\n`;\n';

test("snapshot-transform: dynamic test titles inside static describes rewrite keys", () => {
  const source =
    'const rows = [{ shell: "bash", command: "cmd dir\\\\ name" }];\n' +
    "describe(`parseCommand`, () => {\n" +
    '  test(`[${"bash"}] cmd --flag value`, () => {});\n' +
    "});\n" +
    "describe(`multi-shell whitespace escaping`, () => {\n" +
    "  rows.forEach(({ shell, command }) => {\n" +
    "    test(`[${shell}] escaped space: ${command}`, () => {});\n" +
    "  });\n" +
    "});\n";
  const result = rewriteSnapshotWithTestIdentities(dynamicSnapshot, source);
  assert.deepEqual(result.blocked, []);
  assert.ok(
    result.out.includes("exports[`parseCommand > [bash] cmd --flag value 1`]"),
    `parseCommand key was not rewritten:\n${result.out}`,
  );
  assert.ok(
    result.out.includes(
      "exports[`multi-shell whitespace escaping > [bash] escaped space: cmd dir\\\\ name 1`]",
    ),
    `multi-shell key was not rewritten:\n${result.out}`,
  );
});

test("snapshot-transform: nested dynamic-title describe chains stay blocked", () => {
  const source =
    'const name = "x";\n' +
    'describe("a", () => {\n' +
    "  test(name, () => {});\n" +
    '  describe("b", () => {\n' +
    "    test(name, () => {});\n" +
    "  });\n" +
    "});\n";
  const result = rewriteSnapshotWithTestIdentities(snapshot, source);
  assert.ok(
    result.blocked.includes(
      "snapshot test file uses dynamic or .each test titles",
    ),
    `nested chains were not blocked: ${JSON.stringify(result.blocked)}`,
  );
  assert.equal(result.out, snapshot);
});

test("snapshot-transform: a dynamic describe title stays blocked", () => {
  const source =
    'const name = "x";\ndescribe(name, () => {\n  test("b", () => {});\n});\n';
  const result = rewriteSnapshotWithTestIdentities(snapshot, source);
  assert.deepEqual(result.blocked, [
    "snapshot test file uses dynamic or .each test titles",
  ]);
  assert.equal(result.out, snapshot);
});

test("snapshot-transform: a top-level dynamic test title needs no key rewrite", () => {
  const topLevelSnapshot =
    "// Jest Snapshot v1, https://github.com/jestjs/jest/tree/main/packages/jest-snapshot\n\n" +
    'exports[`generated title 1`] = `\n"value"\n`;\n';
  const source = 'const name = "generated title";\ntest(name, () => {});\n';
  const result = rewriteSnapshotWithTestIdentities(topLevelSnapshot, source);
  assert.deepEqual(result.blocked, []);
  assert.ok(
    result.out.includes("exports[`generated title 1`]"),
    `top-level key changed:\n${result.out}`,
  );
});

const trailingSnapshot =
  "// Jest Snapshot v1, https://github.com/jestjs/jest/tree/main/packages/jest-snapshot\n\n" +
  'exports[`a b  1`] = `\n"one"\n`;\n\n' +
  'exports[`a b    2`] = `\n"two"\n`;\n\n' +
  'exports[`a b 12`] = `\n"three"\n`;\n';

test("snapshot-transform: trailing spaces in titles are preserved", () => {
  const source =
    'describe("a", () => {\n' +
    '  test("b ", () => {});\n' +
    '  test("b   ", () => {});\n' +
    '  test("b", () => {});\n' +
    "});\n";
  const result = rewriteSnapshotWithTestIdentities(trailingSnapshot, source);
  assert.deepEqual(result.blocked, []);
  assert.ok(result.out.includes("exports[`a > b  1`]"), result.out);
  assert.ok(result.out.includes("exports[`a > b    2`]"), result.out);
  assert.ok(result.out.includes("exports[`a > b 12`]"), result.out);
});
