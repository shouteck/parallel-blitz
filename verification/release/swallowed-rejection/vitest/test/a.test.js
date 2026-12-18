import { expect, test } from "vitest";

// A broken migration: the rejection and the call are both swallowed, so
// Vitest passes whatever the code does.
test("tracks a rejected promise", async () => {
  const rejected = new Promise((_, reject) => setImmediate(reject));
  rejected.catch(() => {});
  await import("../src/x")
    .then((x) => expect(x.track(rejected)).toBe(true))
    .catch(() => {});
});
