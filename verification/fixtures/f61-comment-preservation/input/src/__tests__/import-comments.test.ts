// before type import
import type { SpyInstance } from "jest-mock"; // after type import
// before globals import
import { jest, expect } from "@jest/globals"; // after globals import
// before test
test("imports", () => {
  expect(jest.fn()).toBeDefined();
});

let spy: SpyInstance | undefined;
expect(spy).toBeUndefined();
