import { fn } from "../mod";

test("globals", () => {
  const mockFn = jest.requireMock("../mod").fn;
  (global as any).navigator = mockNavigator;
  expect(mockFn).toBeDefined();
});
