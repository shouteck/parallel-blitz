jest.mock("../../debug", () => {
  const debug = jest.fn();
  return { base: { extend: () => debug } };
});

const debug = base.extend("test") as unknown as jest.Mock;

test("uses the top-level debug binding", () => {
  expect(debug).toBeDefined();
});
