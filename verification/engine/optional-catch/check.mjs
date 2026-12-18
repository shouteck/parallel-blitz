import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

let source;
let result;
let unchanged;
let same;

beforeAll(async () => {
  source = `jest.mock('./x');
test('x', () => {
  jest.fn();
  try {
    throw new Error('x');
  } catch {
    expect(true).toBe(true);
  }
});
`;

  result = transformTestSourceForCheck(source, "src/example.test.ts");
});

test("optional-catch: case 1 jest.mock is converted", () => {
  assert.ok(
    result.out.includes("vi.mock('./x');"),
    `jest.mock was not converted:\n${result.out}`,
  );
});

test("optional-catch: case 2 jest.fn is converted", () => {
  assert.ok(
    result.out.includes("vi.fn();"),
    `jest.fn was not converted:\n${result.out}`,
  );
});

test("optional-catch: case 3 optional catch binding stays unchanged", () => {
  assert.ok(
    result.out.includes("  } catch {\n"),
    `optional catch binding changed:\n${result.out}`,
  );
});

test("optional-catch: case 4 placeholder does leak", () => {
  assert.ok(
    !result.out.includes("__parallelBlitzOptionalCatchBinding"),
    `placeholder leaked:\n${result.out}`,
  );
});

test("optional-catch: case 5 unchanged", () => {
  unchanged = `export function f() {
  try {
    throw new Error("x");
  } catch {
    return 1;
  }
}
`;

  same = transformTestSourceForCheck(unchanged, "src/plain.test.ts");

  assert.equal(same.out, unchanged, `unchanged output mismatch:\n${same.out}`);
});
