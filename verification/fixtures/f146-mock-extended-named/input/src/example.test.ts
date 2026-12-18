import { mock, MockProxy } from "jest-mock-extended";

describe("mock extended", () => {
  it("creates a mock", () => {
    const service = mock<{ get(): string }>();
    const proxy: MockProxy<{ get(): string }> = service;

    expect(proxy).toBe(service);
  });
});
