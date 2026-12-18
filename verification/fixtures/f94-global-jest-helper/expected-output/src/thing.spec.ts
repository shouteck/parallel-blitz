import { expect, test } from "vitest";
import { Thing } from "./thing.js";
import { spyThing } from "./testUtils.js";

test("spies on the thing", () => {
  const thing = new Thing();
  const spy = spyThing(thing);
  expect(thing.run()).toBe(1);
  expect(spy).toHaveBeenCalledTimes(1);
});
