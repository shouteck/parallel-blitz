import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

function transform(source, file = "example.test.ts") {
  return transformTestSourceForCheck(source, file);
}

function findCallHasNonNull(out) {
  return /\.mock\.calls\.find\([^\n]*\)!/.test(out);
}

let githubShapeSource;
let githubShape;
let githubShapeAgain;
let destructured;
let destructuredAssignment;
let direct;
let shadowed;
let jsSource;
let js;

beforeAll(async () => {
  githubShapeSource = `const rsyncCall = (execute as jest.Mock).mock.calls.find(args => (args[0] as string).startsWith('rsync'));
expect(rsyncCall[0]).toContain('--exclude .github');
`;

  githubShape = transform(githubShapeSource);
});

test("mock-calls-find-non-null: case 1 TS variable binding is wrapped", () => {
  assert.ok(
    githubShape.out.includes(
      ".mock.calls.find(args => (args[0] as string).startsWith('rsync'))!;",
    ),
    `TS variable binding was not wrapped:\n${githubShape.out}`,
  );
});

test("mock-calls-find-non-null: case 2 githubShape.out", () => {
  githubShapeAgain = transform(githubShape.out);

  assert.equal(
    githubShapeAgain.out,
    githubShape.out,
    `TS variable binding rewrite was not idempotent:\n${githubShapeAgain.out}`,
  );
});

test("mock-calls-find-non-null: case 3 array destructuring is wrapped", () => {
  destructured = transform(
    "const [first] = fn.mock.calls.find(c => c.length > 0);\n",
  );

  assert.ok(
    destructured.out.includes(
      "const [first] = fn.mock.calls.find(c => c.length > 0)!;",
    ),
    `array destructuring was not wrapped:\n${destructured.out}`,
  );
});

test("mock-calls-find-non-null: case 4 array assignment is wrapped", () => {
  destructuredAssignment = transform(
    "[first] = fn.mock.calls.find(c => c.length > 0);\n",
  );

  assert.ok(
    destructuredAssignment.out.includes(
      "[first] = fn.mock.calls.find(c => c.length > 0)!;",
    ),
    `array assignment was not wrapped:\n${destructuredAssignment.out}`,
  );
});

test("mock-calls-find-non-null: case 5 direct indexing is wrapped", () => {
  direct = transform("const arg = fn.mock.calls.find(c => c[0] === 'x')[0];\n");

  assert.ok(
    direct.out.includes(
      "const arg = fn.mock.calls.find(c => c[0] === 'x')![0];",
    ),
    `direct indexing was not wrapped:\n${direct.out}`,
  );
});

test("mock-calls-find-non-null: case 6 case was wrapped", () => {
  for (const [label, source] of [
    [
      "undefined assertion",
      "const missing = fn.mock.calls.find(c => c[0] === 'nope');\nexpect(missing).toBeUndefined();\n",
    ],
    [
      "if guard",
      "const maybe = fn.mock.calls.find(c => c[0] === 'x');\nif (maybe) expect(maybe[0]).toBe('x');\n",
    ],
    [
      "optional access",
      "const opt = fn.mock.calls.find(c => c[0] === 'x');\nexpect(opt?.[0]).toBe('x');\n",
    ],
    [
      "explicit type annotation",
      "const typed: any[] | undefined = fn.mock.calls.find(c => c[0] === 'x');\nexpect(typed[0]).toBe('x');\n",
    ],
    [
      "undefined equality guard",
      "const guarded = fn.mock.calls.find(c => c[0] === 'x');\nif (guarded !== undefined) expect(guarded[0]).toBe('x');\n",
    ],
    [
      "not-undefined assertion",
      "const asserted = fn.mock.calls.find(c => c[0] === 'x');\nexpect(asserted).not.toBeUndefined();\nexpect(asserted[0]).toBe('x');\n",
    ],
  ]) {
    const result = transform(source);
    assert.ok(
      !findCallHasNonNull(result.out),
      `${label} was wrapped:\n${result.out}`,
    );
  }
});

test("mock-calls-find-non-null: case 7 outer binding is wrapped when only nested shadowing was guarded", () => {
  shadowed = transform(`function outer() {
  const x = fn.mock.calls.find(c => c[0] === 'x');
  expect(x[0]).toBe('x');
  function shadow(x) {
    if (x) expect(x[0]).toBe('shadow');
  }
}
`);

  assert.ok(
    shadowed.out.includes("const x = fn.mock.calls.find(c => c[0] === 'x')!;"),
    `outer binding was not wrapped when only nested shadowing was guarded:\n${shadowed.out}`,
  );
});

test("mock-calls-find-non-null: case 8 JS output was wrapped", () => {
  jsSource =
    "const result = fn.mock.calls.find(c => c[0] === 'x');\nexpect(result[0]).toBe('x');\n";

  js = transform(jsSource, "example.test.js");

  assert.ok(
    !js.out.includes(".mock.calls.find(c => c[0] === 'x')!"),
    `JS output was wrapped:\n${js.out}`,
  );
});
