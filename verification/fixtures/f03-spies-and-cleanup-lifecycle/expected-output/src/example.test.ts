import { afterEach, beforeEach, expect, test, vi } from "vitest";

const cart = {
  total: () => 10,
};

beforeEach(() => vi.clearAllMocks());

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

test("spies and restores", () => {
  const spy = vi.spyOn(cart, "total").mockReturnValue(3);

  expect(cart.total()).toBe(3);
  spy.mockRestore();
  expect(cart.total()).toBe(10);
});
