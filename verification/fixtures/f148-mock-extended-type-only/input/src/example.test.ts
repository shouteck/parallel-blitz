import type { MockProxy } from "jest-mock-extended";

describe("mock extended types", () => {
  it("uses the type", () => {
    const value: MockProxy<{ get(): string }> | null = null;

    expect(value).toBeNull();
  });
});
