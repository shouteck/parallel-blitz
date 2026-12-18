import { expect, test } from "vitest";

test("real timers", () => {
  expect(typeof setTimeout).toBe("function");
});
