import { expect, test, vi } from "vitest";

vi.setConfig({
  testTimeout: 30_000,
  hookTimeout: 30_000,
});

test("configured timeout", () => {
  expect(true).toBe(true);
});
