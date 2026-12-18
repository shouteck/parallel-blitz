import {
  type Mock,
  type MockInstance as SpyInstance,
  expect,
  test,
} from "vitest";

test("types", () => {
  const spy: SpyInstance | undefined = undefined;
  const mock: Mock | undefined = undefined;
  expect(spy).toBe(mock);
});
