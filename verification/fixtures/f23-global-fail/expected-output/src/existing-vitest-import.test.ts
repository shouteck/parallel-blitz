import { expect, test } from "vitest";

test("expect is added to an existing vitest import", () => {
  expect.fail("existing import");
});
