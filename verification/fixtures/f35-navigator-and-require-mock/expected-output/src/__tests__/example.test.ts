import { expect, test, vi } from "vitest";
import { fn } from "../mod";

test("globals", () => {
  const mockFn = vi.mocked(fn);
  Object.defineProperty(globalThis, "navigator", {
    value: mockNavigator,
    writable: true,
    configurable: true,
  });
  expect(mockFn).toBeDefined();
});
