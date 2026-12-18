const spacing = "kept";
test("irregular blank lines", () => {
  const fn = jest.fn();

  expect(spacing).toBe("kept");
  fn();
});
