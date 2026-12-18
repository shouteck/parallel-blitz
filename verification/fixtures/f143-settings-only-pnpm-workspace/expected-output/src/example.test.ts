import { describe, expect, it, vi } from "vitest";

describe("math", () => {
  it("uses a fn", () => {
    const double = vi.fn((x: number) => x * 2).mockReturnValue(4);

    expect(double(2)).toBe(4);
    expect(double).toHaveBeenCalledWith(2);
  });
});
