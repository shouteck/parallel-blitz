import { sum } from "../src/sum.js";

test("sum adds", () => {
  expect(sum(1, 2)).toBe(3);
});
