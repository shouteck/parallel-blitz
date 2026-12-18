import { expect, test, vi } from "vitest";

const mockObj = vi.hoisted(() => ({
  send: vi.fn().mockResolvedValue(true),
  retries: 3,
  label: "ready",
}));

vi.mock("../mod", () => ({
  send: mockObj.send,
}));

test("example", () => {
  expect(mockObj.label).toBe("ready");
});
