import { JestMockExtended as JME } from "jest-mock-extended";

describe("mock extended config", () => {
  it("resets configuration", () => {
    JME.resetConfig();

    expect(true).toBe(true);
  });
});
