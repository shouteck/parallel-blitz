// before type import
// before globals import
import { type MockInstance as SpyInstance, expect, test, vi } from "vitest"; // after type import

// after globals import
// before test
test("imports", () => {
  expect(vi.fn()).toBeDefined();
});

let spy: SpyInstance | undefined;
expect(spy).toBeUndefined();
