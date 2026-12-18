import { expect, test, vi } from "vitest";

vi.doMock("../mod", () => ({
  fn: vi.fn(),
}));

test("example", () => {
  const mock = vi.fn().mockImplementationOnce(() => {});
  expect(mock).toBeDefined();
});
