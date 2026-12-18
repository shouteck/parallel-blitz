jest.unstable_mockModule("../mod", () => ({
  fn: jest.fn(),
}));

test("example", () => {
  const mock = jest.fn().mockImplementationOnce();
  expect(mock).toBeDefined();
});
