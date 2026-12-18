import { describe, expect, it } from "vitest";
import { makeService } from "../test/testhelpers";

describe("helper mock extended", () => {
  it("uses a helper mock", () => {
    expect(makeService().get()).toBeUndefined();
  });
});
