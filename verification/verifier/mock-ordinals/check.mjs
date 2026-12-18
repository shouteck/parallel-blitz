// Proves inserted top-level mock calls do not renumber structural function keys.
// Usage: node verification/verifier/mock-ordinals/check.mjs (after `pnpm build`).
import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { detachedAssertionRisks } from "../../../dist/verifier/async-assertions.js";

const file = "test/example.test.ts";
const beforeSource = `import fs from "fs";
import { describe, expect, jest, test } from "@jest/globals";

describe("x", () => {
  test("t", async () => {
    await helper("a", async (d) => {
      jest.spyOn(require("fs") as typeof fs, "readFileSync");
      expect(1).toBe(1);
    });
  });
});
`;
const mockLine = `vi.mock("fs", async (importOriginal) => ({ ...(await importOriginal<object>()) }));`;
const after = `import fs from "fs";
import { describe, expect, test, vi } from "vitest";

${mockLine}
${mockLine}

describe("x", () => {
  test("t", async () => {
    await helper("a", async (d) => {
      vi.spyOn(fs, "readFileSync");
      expect(1).toBe(1);
    });
  });
});
`;

let insertedMocks;
let newlyAsync;
let pairedMocks;

beforeAll(() => {
  insertedMocks = detachedAssertionRisks(file, beforeSource, after);
  const beforeNotAsync = beforeSource.replace("async (d) =>", "(d) =>");
  newlyAsync = detachedAssertionRisks(file, beforeNotAsync, after);
  const beforeJestMock = beforeSource.replace(
    'describe("x"',
    'jest.mock("./a");\n\ndescribe("x"',
  );
  const afterViMock = after.replace(
    `${mockLine}\n${mockLine}`,
    'vi.mock("./a")',
  );
  pairedMocks = detachedAssertionRisks(file, beforeJestMock, afterViMock);
});

test("mock-ordinals: inserted vi.mock lines keep structural keys", () => {
  assert.equal(
    insertedMocks.length,
    0,
    `inserted vi.mock lines shifted structural keys: ${JSON.stringify(insertedMocks)}`,
  );
});

test("mock-ordinals: newly async callback is still reported", () => {
  assert.equal(
    newlyAsync.length,
    1,
    `newly async callback should still be reported once: ${JSON.stringify(newlyAsync)}`,
  );
});

test("mock-ordinals: paired jest.mock and vi.mock lines keep structural keys", () => {
  assert.equal(
    pairedMocks.length,
    0,
    `paired jest.mock/vi.mock lines shifted structural keys: ${JSON.stringify(pairedMocks)}`,
  );
});
