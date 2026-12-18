import { describe, expect, it } from "vitest";
import { mock } from "jest-mock-extended/lib/Mock";

describe("deep mock extended", () => {
  it("blocks", () => {
    expect(mock).toBeDefined();
  });
});
