import { expect, test, vi } from "vitest";
import getUser from "./api/getUser";

vi.mock("./api/getUser", () => ({
  default: vi.fn(() => "mocked"),
}));

test("default export factory", () => {
  expect(getUser()).toBe("mocked");
});
