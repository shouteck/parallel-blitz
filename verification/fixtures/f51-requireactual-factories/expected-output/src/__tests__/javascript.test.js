import { expect, test, vi } from "vitest";

vi.mock("../src/factory", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, b: 2 };
});

test("javascript requireActual factory", () => {
  expect(true).toBe(true);
});
