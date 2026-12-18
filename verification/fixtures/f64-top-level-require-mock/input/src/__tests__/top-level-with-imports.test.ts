import { seedValue } from "../seed";

const __mock_api = "existing binding";

jest.mock("../api", () => ({
  __setDispatchHandler: jest.fn(),
}));

const apiMock = jest.requireMock("../api");

test("top-level requireMock with imports", () => {
  expect(apiMock).toBeDefined();
  expect(seedValue).toBeDefined();
  expect(__mock_api).toBe("existing binding");
});
