import assert from "node:assert/strict";
import { test } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

function transform(source, filename = "example.test.ts") {
  return transformTestSourceForCheck(source, filename);
}

test("method-key-globals: a class method key is not a test global", () => {
  const input = `class X {
  private describe(): string {
    return "x";
  }
  m(): string {
    return this.describe();
  }
}
`;
  const result = transform(input, "expect-xml.ts");
  assert.equal(result.out, input);
});

test("method-key-globals: object keys are not test globals", () => {
  const input = `const o = { expect: 1, test() {} };
`;
  const result = transform(input);
  assert.equal(result.out, input);
});

test("method-key-globals: a shorthand object property is a value reference", () => {
  const input = `const o = { describe };
`;
  const result = transform(input);
  assert.equal(
    result.out,
    `import { describe } from 'vitest';

${input}`,
  );
});

test("method-key-globals: normal test globals still get imports", () => {
  const input = `describe("x", () => {
  it("y", () => {
    expect(1).toBe(1);
  });
});
`;
  const result = transform(input);
  assert.equal(
    result.out,
    `import { describe, expect, it } from "vitest";

${input}`,
  );
});

test("method-key-globals: labels are not test globals", () => {
  const input = `describe: while (true) {
  break describe;
}
`;
  const result = transform(input);
  assert.equal(result.out, input);
});

test("method-key-globals: type and class property keys are not test globals", () => {
  const input = `interface X {
  expect: number;
  test(): void;
}
class Y {
  describe = 1;
}
`;
  const result = transform(input);
  assert.equal(result.out, input);
});
