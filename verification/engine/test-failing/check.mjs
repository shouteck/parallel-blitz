import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

function transform(source) {
  return transformTestSourceForCheck(source, "example.test.ts");
}

let converted;
let local;

beforeAll(async () => {
  converted = [
    ["test.failing", 'test.failing("a", () => { expect(1).toBe(2); });'],
    ["it.failing", 'it.failing("a", () => { expect(1).toBe(2); });'],
    [
      "test.only.failing",
      'test.only.failing("a", () => { expect(1).toBe(2); });',
    ],
    ["it.only.failing", 'it.only.failing("a", () => { expect(1).toBe(2); });'],
    [
      "test.skip.failing",
      'test.skip.failing("a", () => { expect(1).toBe(2); });',
    ],
    ["it.skip.failing", 'it.skip.failing("a", () => { expect(1).toBe(2); });'],
    [
      "async callback",
      'test.failing("a", async () => { expect(1).toBe(2); });',
    ],
  ];
});

test("test-failing: case 1 case is converted", () => {
  for (const [label, source] of converted) {
    const result = transform(source);
    assert.ok(
      result.out.includes(".fails("),
      `${label} was not converted:\n${result.out}`,
    );
    assert.ok(
      !result.out.includes(".failing"),
      `${label} output still contains .failing:\n${result.out}`,
    );
    assert.equal(
      result.blocked.length,
      0,
      `${label} was blocked: ${JSON.stringify(result.blocked)}`,
    );
  }
});

test("test-failing: case 2 case.each is blocked as required", () => {
  for (const chain of [
    "test.failing",
    "it.failing",
    "test.only.failing",
    "test.skip.failing",
    "it.only.failing",
    "it.skip.failing",
  ]) {
    const source = `${chain}.each([[1]])("a %i", (n) => {});`;
    const result = transform(source);
    assert.ok(
      result.blocked.includes("test.failing.each requires manual conversion"),
      `${chain}.each was not blocked as required: ${JSON.stringify(result.blocked)}`,
    );
    assert.ok(
      result.out.includes(`${chain}.each`),
      `${chain}.each output did not stay unchanged:\n${result.out}`,
    );
  }
});

test("test-failing: case 3 local test object stays unchanged", () => {
  local = transform("const test = { failing: () => {} }; test.failing();\n");

  assert.ok(
    local.out.includes("test.failing();") && !local.out.includes(".fails"),
    `local test object changed:\n${local.out}`,
  );
});

test("test-failing: local test object avoids blocking", () => {
  assert.equal(
    local.blocked.length,
    0,
    `local test object was blocked: ${JSON.stringify(local.blocked)}`,
  );
});
