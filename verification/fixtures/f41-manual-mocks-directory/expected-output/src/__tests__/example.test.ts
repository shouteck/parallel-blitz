import { expect, test, vi } from "vitest";

vi.mock("@actions/core");

test("example", () => {
  expect(true).toBe(true);
});
