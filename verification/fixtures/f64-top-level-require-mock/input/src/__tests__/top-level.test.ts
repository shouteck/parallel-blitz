jest.mock("../api", () => ({
  __setDispatchHandler: jest.fn(),
}));

const { __setDispatchHandler } = jest.requireMock("../api") as any;
const apiMock = jest.requireMock("../api");

test("top-level requireMock", () => {
  expect(__setDispatchHandler).toBeDefined();
  expect(apiMock).toBeDefined();
});
