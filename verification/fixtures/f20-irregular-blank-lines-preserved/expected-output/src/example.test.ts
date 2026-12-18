import { expect, test, vi } from "vitest";

const spacing = "kept";
test("irregular blank lines", () => {
  const fn = vi.fn();

  expect(spacing).toBe("kept");
  fn();
});
