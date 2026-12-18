import { expect, test, vi } from "vitest";

test("explicit vitest import", () => {
  const fn = vi.fn().mockResolvedValue("ok");

  return expect(fn()).resolves.toBe("ok");
});
