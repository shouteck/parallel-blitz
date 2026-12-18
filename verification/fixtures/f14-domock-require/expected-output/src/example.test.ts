import { beforeEach, expect, test, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
});

test("uses a non-hoisted mock", async () => {
  vi.doMock("./config", () => ({
    flag: true,
  }));

  const { flag } = await import("./config");

  expect(flag).toBe(true);
});
