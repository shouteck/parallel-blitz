jest.mock("../src/factory", () => {
  const actual = jest.requireActual("../src/factory");
  return { ...actual, b: 2 };
});

test("javascript requireActual factory", () => {
  expect(true).toBe(true);
});
