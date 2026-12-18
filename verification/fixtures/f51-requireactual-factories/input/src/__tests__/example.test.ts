jest.mock("../src/factory", () => function Factory() {});
jest.mock("../src/classy", () => class Classy {});

test("factories", () => {
  expect(true).toBe(true);
});
