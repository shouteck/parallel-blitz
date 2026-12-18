import { expect, jest, test } from "@jest/globals";

test("explicit jest import", () => {
  const fn = jest.fn().mockResolvedValue("ok");

  return expect(fn()).resolves.toBe("ok");
});
