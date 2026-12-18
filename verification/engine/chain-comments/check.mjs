import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

const runResult = (s) => transformTestSourceForCheck(s, "src/a.test.ts");
const run = (s) => runResult(s).out;
let out;
let block;
let trailing;
let timeout;
let rerun;
let jestWord;
let trailingBlank;
let trailingBlankInput;
let noFinalNewline;
let noFinalNewlineInput;

beforeAll(() => {
  const input = `test("x", () => {
  const s = (
    jest
      // @ts-expect-error private method
      .spyOn(obj, "p")
      // @ts-expect-error second
      .mockImplementation(() => 1)
  );
});
`;
  out = run(input);
  block = run(`test("x", () => {\n  jest /* note */.fn();\n});\n`);
  trailing = run(
    `test("x", () => {\n  const t = jest.spyOn(obj, "q") // trailing note\n});\n`,
  );
  timeout = run(`test("x", () => {\n  // keep\n  jest.setTimeout(10);\n});\n`);
  rerun = run(out);
  jestWord = runResult(`// Jest setup is deliberate.
describe("test jest", () => {
  it("works", () => {
    expect(1).toBe(1);
  });
});
`);
  trailingBlankInput =
    `test('works', () => {
  expect(1).toBe(1);
});
` + "\n";
  trailingBlank = run(trailingBlankInput);
  noFinalNewlineInput = `test('works', () => {
  expect(1).toBe(1);
});`;
  noFinalNewline = run(noFinalNewlineInput);
});

test("chain-comments: ts-expect-error comments are preserved", () => {
  assert.ok(
    out.indexOf("// @ts-expect-error private method") !== -1 &&
      out.includes("// @ts-expect-error second"),
    `missing ts-expect-error comments:\n${out}`,
  );
});

test("chain-comments: the first comment stays between vi and spyOn", () => {
  const viPos = out.indexOf("vi\n");
  const firstComment = out.indexOf("// @ts-expect-error private method");
  const spy = out.indexOf('.spyOn(obj, "p")');
  assert.ok(
    viPos !== -1 && viPos < firstComment && firstComment < spy,
    `comment is not between vi and spyOn:\n${out}`,
  );
});

test("chain-comments: no jest identifier remains", () => {
  assert.ok(!out.includes("jest"), `jest remains:\n${out}`);
});

test("chain-comments: a block comment is preserved", () => {
  assert.ok(block.includes("/* note */"), `block comment dropped:\n${block}`);
});

test("chain-comments: a trailing comment is preserved", () => {
  assert.ok(
    trailing.includes("// trailing note"),
    `trailing comment dropped:\n${trailing}`,
  );
});

test("chain-comments: a setTimeout comment is preserved", () => {
  assert.ok(
    timeout.includes("// keep"),
    `setTimeout comment dropped:\n${timeout}`,
  );
});

test("chain-comments: the transform is idempotent", () => {
  assert.equal(rerun, out, `not idempotent:\n${rerun}`);
});

test("chain-comments: a Jest comment is preserved and listed while a title renames", () => {
  assert.ok(
    jestWord.out.includes("// Jest setup is deliberate."),
    `Jest comment changed:
${jestWord.out}`,
  );
  assert.ok(
    jestWord.out.includes("test vitest"),
    `title did not rename:
${jestWord.out}`,
  );
  assert.ok(
    jestWord.notices.includes(
      "Left 1 comment line that mentions Jest in src/a.test.ts (line 1) for the maintainer to reword.",
    ),
    `missing single-line notice in ${JSON.stringify(jestWord.notices)}`,
  );
  assert.deepEqual(jestWord.notices, [
    "Left 1 comment line that mentions Jest in src/a.test.ts (line 1) for the maintainer to reword.",
    "Renamed 1 Jest mentions to Vitest in test titles of src/a.test.ts.",
  ]);
});

test("chain-comments: trailing blank lines are preserved", () => {
  assert.ok(
    trailingBlank.endsWith("});\n\n"),
    `trailing blank line missing at end: ${JSON.stringify(trailingBlank.slice(-12))}`,
  );
  assert.equal(
    trailingBlank,
    `import { expect, test } from 'vitest';\n\n` + trailingBlankInput,
    "output differs by more than the added import line",
  );
});

test("chain-comments: a missing final newline is preserved", () => {
  assert.ok(
    !noFinalNewline.endsWith("\n"),
    `unexpected final newline: ${JSON.stringify(noFinalNewline.slice(-12))}`,
  );
  assert.equal(
    noFinalNewline,
    `import { expect, test } from 'vitest';\n\n` + noFinalNewlineInput,
    "no-newline output differs by more than the added import line",
  );
});
