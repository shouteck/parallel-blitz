import { log } from "./logger";

const mockLog = jest.fn();

jest.mock("./logger", () => ({
  log: mockLog,
}));

test("hoisted mock value", () => {
  log("x");

  expect(mockLog).toHaveBeenCalledWith("x");
});
