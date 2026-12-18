import { describe, expect, it } from "vitest";
import type { MockProxy } from "vitest-mock-extended";

describe("mock extended types", () => {
  it("uses the type", () => {
    const value: MockProxy<{ get(): string }> | null = null;

    expect(value).toBeNull();
  });
});
