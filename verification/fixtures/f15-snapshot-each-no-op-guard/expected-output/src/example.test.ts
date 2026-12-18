import { describe, expect, it, test } from "vitest";

const double = (x: number) => x * 2;

describe.each([["x"], ["y"]])("%s", (label) => {
  test.each([
    [1, 2],
    [2, 4],
  ])("double(%i) -> %i", (input, expected) => {
    expect(double(input)).toBe(expected);
    expect({ input, label }).toMatchSnapshot();
  });
});

it("inline snapshot", () => {
  expect("ok").toMatchInlineSnapshot(`"ok"`);
});
