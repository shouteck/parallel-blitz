test("mockReset drops implementation", () => {
  const fn = jest.fn(() => "impl");

  expect(fn()).toBe("impl");
  fn.mockReset();
  expect(fn()).toBeUndefined();
});
