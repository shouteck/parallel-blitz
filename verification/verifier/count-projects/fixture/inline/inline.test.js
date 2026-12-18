import { expect, test } from "vitest";

test("inline project assertion", () => {
  expect([1, 2]).toHaveLength(2);
});
