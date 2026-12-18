import { expect, test } from "vitest";

const jest = {
  fn: () => () => "local",
};

test("local jest binding stays unchanged", () => {
  const fn = jest.fn();
  expect(fn()).toBe("local");
});
