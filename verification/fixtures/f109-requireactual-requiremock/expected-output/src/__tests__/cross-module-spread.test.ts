import { expect, test, vi } from "vitest";

vi.mock("virtual-mod", async () => {
  const actual = await vi.importActual<
    typeof import("../__mocks__/virtual-mod")
  >("../__mocks__/virtual-mod");

  return {
    ...actual,
    extra: class {},
  };
});

test("cross-module spread", () => {
  expect(true).toBe(true);
});
