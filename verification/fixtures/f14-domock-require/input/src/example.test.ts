beforeEach(() => {
  jest.resetModules();
});

test("uses a non-hoisted mock", () => {
  jest.doMock("./config", () => ({
    flag: true,
  }));

  const { flag } = require("./config");

  expect(flag).toBe(true);
});
