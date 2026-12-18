import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

function transform(source, file = "example.test.ts") {
  return transformTestSourceForCheck(source, file);
}

let declaration;
let tsx;
let assignment;
let directElement;
let directLength;
let directAlready;
let optionalDirect;
let jsDirectSource;
let jsDirect;
let already;
let jsSource;
let js;
let expectation;
let commented;
let objectPattern;
let realPath;
let realSource;
let real;

beforeAll(async () => {
  declaration = transform("const [key, value] = fn.mock.lastCall;");
});

test("last-call-non-null: case 1 TS variable declaration is wrapped", () => {
  assert.ok(
    declaration.out.includes("const [key, value] = fn.mock.lastCall!;"),
    `TS variable declaration was not wrapped:\n${declaration.out}`,
  );
});

test("last-call-non-null: case 2 TSX tabwrangler shape is wrapped", () => {
  tsx = transform(
    `function lastSaved(onSaveSetting: jest.Mock) {
  const [key, value] = onSaveSetting.mock.lastCall;
  expect(key).toBe("activeHours");
  return value;
}
`,
    "ActiveHours.test.tsx",
  );

  assert.ok(
    tsx.out.includes("onSaveSetting.mock.lastCall!;"),
    `TSX tabwrangler shape was not wrapped:\n${tsx.out}`,
  );
});

test("last-call-non-null: case 3 array assignment is wrapped", () => {
  assignment = transform("[a, b] = fn.mock.lastCall;");

  assert.ok(
    assignment.out.includes("[a, b] = fn.mock.lastCall!;"),
    `array assignment was not wrapped:\n${assignment.out}`,
  );
});

test("last-call-non-null: case 4 direct element access is wrapped", () => {
  directElement = transform(
    "expect(res.send.mock.lastCall[0]).toEqual({ ok: true });",
  );

  assert.ok(
    directElement.out.includes("res.send.mock.lastCall![0]"),
    `direct element access was not wrapped:\n${directElement.out}`,
  );
});

test("last-call-non-null: case 5 direct length access is wrapped", () => {
  directLength = transform("expect(fn.mock.lastCall.length).toBe(1);");

  assert.ok(
    directLength.out.includes("fn.mock.lastCall!.length"),
    `direct length access was not wrapped:\n${directLength.out}`,
  );
});

test("last-call-non-null: case 6 already-non-null direct access stays unchanged", () => {
  directAlready = transform("expect(fn.mock.lastCall!.length).toBe(1);");

  assert.ok(
    directAlready.out.includes("fn.mock.lastCall!.length") &&
      !directAlready.out.includes("lastCall!!"),
    `already-non-null direct access changed:\n${directAlready.out}`,
  );
});

test("last-call-non-null: case 7 optional direct access was wrapped", () => {
  optionalDirect = transform(
    "expect(res.send.mock.lastCall?.[0]).toEqual({ ok: true });",
  );

  assert.ok(
    optionalDirect.out.includes("res.send.mock.lastCall?.[0]") &&
      !optionalDirect.out.includes("lastCall!"),
    `optional direct access was wrapped:\n${optionalDirect.out}`,
  );
});

test("last-call-non-null: case 8 jsDirectSource", () => {
  jsDirectSource = "const first = res.send.mock.lastCall[0];";

  jsDirect = transform(jsDirectSource, "example.test.js");

  assert.equal(
    jsDirect.out,
    jsDirectSource,
    `JS direct access output was not byte-identical:\n${JSON.stringify(jsDirect.out)}`,
  );
});

test("last-call-non-null: case 9 already-non-null expression stays unchanged", () => {
  already = transform("const [key, value] = fn.mock.lastCall!;");

  assert.ok(
    already.out.includes("fn.mock.lastCall!;") &&
      !already.out.includes("fn.mock.lastCall!!"),
    `already-non-null expression changed:\n${already.out}`,
  );
});

test("last-call-non-null: case 10 case was wrapped", () => {
  for (const [label, source] of [
    ["optional mock", "const [key, value] = fn.mock?.lastCall;"],
    [
      "optional lastCall element",
      "const [key, value] = fn.mock.lastCall?.[0];",
    ],
  ]) {
    const result = transform(source);
    assert.ok(
      !result.out.includes("lastCall!"),
      `${label} was wrapped:\n${result.out}`,
    );
  }
});

test("last-call-non-null: case 11 jsSource", () => {
  jsSource = "const [key, value] = fn.mock.lastCall;";

  js = transform(jsSource, "example.test.js");

  assert.equal(
    js.out,
    jsSource,
    `JS output was not byte-identical:\n${JSON.stringify(js.out)}`,
  );
});

test("last-call-non-null: case 12 call-position lastCall stays unchanged", () => {
  expectation = transform("expect(fn.mock.lastCall).toEqual([1, 2]);");

  assert.ok(
    expectation.out.includes("expect(fn.mock.lastCall).toEqual") &&
      !expectation.out.includes("lastCall!"),
    `call-position lastCall changed:\n${expectation.out}`,
  );
});

test("last-call-non-null: case 13 1", () => {
  commented = transform("const [a] = /*before*/ fn.mock.lastCall;");

  assert.equal(
    (commented.out.match(/\/\*before\*\//g) ?? []).length,
    1,
    `comment was not preserved exactly once:\n${commented.out}`,
  );
});

test("last-call-non-null: case 14 object destructuring stays unchanged", () => {
  objectPattern = transform("const { length } = fn.mock.lastCall;");

  assert.ok(
    objectPattern.out.includes("const { length } = fn.mock.lastCall;") &&
      !objectPattern.out.includes("lastCall!"),
    `object destructuring changed:\n${objectPattern.out}`,
  );
});

// Source: tabwrangler/tabwrangler app/js/OptionsTab/ActiveHours.test.tsx, MIT.
test("last-call-non-null: case 15 real ActiveHours.test.tsx output does contain the non-null assertion", () => {
  realPath = fileURLToPath(
    new URL("./fixtures/ActiveHours.test.tsx", import.meta.url),
  );

  realSource = fs.readFileSync(realPath, "utf8");

  real = transform(realSource, realPath);

  assert.ok(
    real.out.includes("onSaveSetting.mock.lastCall!;"),
    "real ActiveHours.test.tsx output does not contain the non-null assertion",
  );
});
