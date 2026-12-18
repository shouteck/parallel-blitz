import { describe, expect, it, vi } from "vitest";

vi.mock("./api");

describe("nested mock", () => {
  it("runs", () => {
    expect(true).toBe(true);
  });
});
