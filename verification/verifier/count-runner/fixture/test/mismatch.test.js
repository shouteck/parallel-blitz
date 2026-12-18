import { expect, test } from "vitest";

test("a mismatched inline snapshot still fails", () => {
  expect("actual").toMatchInlineSnapshot(`"expected"`);
});
