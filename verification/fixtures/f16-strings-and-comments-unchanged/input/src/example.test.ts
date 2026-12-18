// jest.fn() and .mockImplementation() must stay text in this comment.
const text = "jest.fn() and .mockImplementation() stay text";

test("strings and comments are not code", () => {
  const fn = jest.fn();
  fn();
  expect(text).toContain("jest.fn()");
});
