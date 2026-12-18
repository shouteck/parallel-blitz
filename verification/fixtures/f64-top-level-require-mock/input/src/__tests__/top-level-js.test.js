jest.mock("../api", () => ({
  __setDispatchHandler: jest.fn(),
}));

const apiMock = jest.requireMock("../api");

test("top-level requireMock in JavaScript", () => {
  expect(apiMock).toBeDefined();
});
