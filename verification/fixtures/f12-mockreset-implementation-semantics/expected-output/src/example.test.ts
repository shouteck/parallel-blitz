import { expect, test, vi } from "vitest";

test("mockReset drops implementation", () => {
  const fn = vi.fn().mockImplementation(() => "impl");

  expect(fn()).toBe("impl");
  fn.mockReset();
  expect(fn()).toBeUndefined();
});
