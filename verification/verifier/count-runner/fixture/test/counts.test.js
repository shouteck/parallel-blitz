import { expect, test } from "vitest";

test("two inline snapshots and one matcher", () => {
  expect({ a: 1 }).toMatchInlineSnapshot(`
    {
      "a": 1,
    }
  `);
  expect("two").toMatchInlineSnapshot(`"two"`);
  expect(1 + 1).toBe(2);
});

test("file snapshot and inline error snapshot", () => {
  expect({ b: 2 }).toMatchSnapshot();
  expect(() => {
    throw new Error("boom");
  }).toThrowErrorMatchingInlineSnapshot(`[Error: boom]`);
});

test("inline snapshot in a helper called twice", () => {
  const check = (value) => expect(value).toBe(value);
  check(1);
  check(2);
  expect([1, 2]).toMatchInlineSnapshot(`
    [
      1,
      2,
    ]
  `);
});
