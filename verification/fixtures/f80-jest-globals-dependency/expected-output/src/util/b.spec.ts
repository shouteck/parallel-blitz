import { afterEach, describe, expect, it } from "vitest";
import { makeStore } from "./test_helpers";
import { plainValue } from "./plain";

afterEach(() => {
  expect(plainValue).toBe("plain");
});

describe("b", () => {
  it("gets a key", () => {
    const store = makeStore();

    expect(store.get("beta")).toBe("beta");
  });
});
