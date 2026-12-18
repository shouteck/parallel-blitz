import type { SpyInstance, Mock } from "jest-mock";

test("types", () => {
  const spy: SpyInstance | undefined = undefined;
  const mock: Mock | undefined = undefined;
  expect(spy).toBe(mock);
});
