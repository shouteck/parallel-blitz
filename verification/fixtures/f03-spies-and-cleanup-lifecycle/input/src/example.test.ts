const cart = {
  total: () => 10,
};

beforeEach(() => jest.clearAllMocks());

afterEach(() => {
  jest.resetAllMocks();
  jest.restoreAllMocks();
});

test("spies and restores", () => {
  const spy = jest.spyOn(cart, "total").mockReturnValue(3);

  expect(cart.total()).toBe(3);
  spy.mockRestore();
  expect(cart.total()).toBe(10);
});
