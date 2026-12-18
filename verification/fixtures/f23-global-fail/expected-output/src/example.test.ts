import { expect, test } from "vitest";

test("global fail with a message rewrites", () => {
  expect.fail("Should have thrown an error");
});

test("global fail without a message rewrites", () => {
  expect.fail();
});
