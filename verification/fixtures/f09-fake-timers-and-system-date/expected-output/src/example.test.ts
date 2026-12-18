import { afterEach, beforeEach, expect, test, vi } from "vitest";

const now = new Date("2024-01-01T00:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ now });
});

afterEach(() => {
  vi.useRealTimers();
});

test("system date", () => {
  expect(Date.now()).toBe(now.getTime());
});
