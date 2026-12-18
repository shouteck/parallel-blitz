import { describe, expect, it } from "vitest";
import { VitestMockExtended as JME } from "vitest-mock-extended";

describe("mock extended config", () => {
  it("resets configuration", () => {
    JME.resetConfig();

    expect(true).toBe(true);
  });
});
