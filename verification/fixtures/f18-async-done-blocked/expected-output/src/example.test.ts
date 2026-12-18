import { test } from "vitest";

test("async done", async (done) => {
  await Promise.resolve();
  done();
});
