import { expect, test } from "vitest";
import { add } from "#/util/math.js";

test("example", () => {
  expect(add(1, 2)).toBe(3);
});
