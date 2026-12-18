jest.mock("virtual-mod", () => ({
  ...jest.requireActual<typeof import("../__mocks__/virtual-mod")>(
    "../__mocks__/virtual-mod",
  ),
  extra: class {},
}));

test("cross-module spread", () => {
  expect(true).toBe(true);
});
