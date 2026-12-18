import { test } from "vitest";

const fail = (message?: string) => {
  throw new Error(message);
};
const obj = {
  fail(message?: string) {
    throw new Error(message);
  },
};

test("shadowed and member fail calls stay unchanged", () => {
  fail("local");
  obj.fail("member");
});
