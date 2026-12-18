import { expect, test, vi } from "vitest";
import { log } from "./logger";

const { mockLog } = vi.hoisted(() => ({
  mockLog: vi.fn(),
}));

vi.mock("./logger", () => ({
  log: mockLog,
}));

test("hoisted mock value", () => {
  log("x");

  expect(mockLog).toHaveBeenCalledWith("x");
});
