import { expect, test, vi } from "vitest";

vi.mock("../src/factory", () => ({
  default: function Factory() {},
}));
vi.mock("../src/classy", () => ({
  default: class Classy {},
}));

test("factories", () => {
  expect(true).toBe(true);
});
