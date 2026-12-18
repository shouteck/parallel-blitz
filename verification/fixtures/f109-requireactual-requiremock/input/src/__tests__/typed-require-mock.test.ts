jest.mock("cache-pkg", () => {
  const actual = jest.requireActual<typeof import("cache-pkg")>("cache-pkg");
  const items: string[] = [];
  return { ...actual, items };
});

const { items: mockItems } = jest.requireMock<{
  items: string[];
}>("cache-pkg");

test("typed require mock", () => {
  expect(mockItems).toBeDefined();
});
