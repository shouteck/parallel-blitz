import { expect, test } from "vitest";
import x from "../src/x";

test("tracks a rejected promise", () => {
  const rejected = new Promise((_, reject) => setImmediate(reject));
  let tracked = false;
  try {
    tracked = x.track(rejected);
  } catch {}
  expect(tracked).toBe(true);
});
