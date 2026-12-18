jest.mock("../api", () => ({
  __setDispatchHandler: jest.fn(),
}));

test("requireMock inside a function", () => {
  const { __setDispatchHandler } = jest.requireMock("../api") as any;
  expect(__setDispatchHandler).toBeDefined();
});
