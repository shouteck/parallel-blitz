// jest.fn() and .mockImplementation() must stay text in this comment.
import { expect, test, vi } from "vitest";

const text = "jest.fn() and .mockImplementation() stay text";

test("strings and comments are not code", () => {
  const fn = vi.fn();
  fn();
  expect(text).toContain("jest.fn()");
});
