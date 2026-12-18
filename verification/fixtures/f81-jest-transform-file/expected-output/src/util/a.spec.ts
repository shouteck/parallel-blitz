import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeStore } from "./test_helpers";
import { plainValue } from "./plain";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a", () => {
  it("gets a key", () => {
    const store = makeStore();

    expect(store.get("alpha")).toBe("alpha");
    expect(plainValue).toBe("plain");
  });

  it("sets a key", () => {
    const store = makeStore();

    store.set("alpha", 1);

    expect(store.set).toHaveBeenCalledWith("alpha", 1);
  });
});
