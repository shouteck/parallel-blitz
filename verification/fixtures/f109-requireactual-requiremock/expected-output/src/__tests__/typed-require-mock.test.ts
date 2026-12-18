import { expect, test, vi } from "vitest";
import * as __mock_cachepkg from "cache-pkg";

vi.mock("cache-pkg", async (importOriginal) => {
  const actual = await importOriginal<typeof import("cache-pkg")>();
  const items: string[] = [];
  return { ...actual, items };
});

const { items: mockItems } = __mock_cachepkg as unknown as {
  items: string[];
};

test("typed require mock", () => {
  expect(mockItems).toBeDefined();
});
