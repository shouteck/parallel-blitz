import { expect, test } from "vitest";

test("file project assertions", () => {
  expect(1 + 1).toBe(2);
  expect("file").toContain("le");
});
