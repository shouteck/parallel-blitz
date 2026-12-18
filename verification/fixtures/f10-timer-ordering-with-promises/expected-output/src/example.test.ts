import { expect, test, vi } from "vitest";

test("flushes promise timer callbacks", async () => {
  vi.useFakeTimers();
  const spy = vi.fn();

  setTimeout(() => {
    Promise.resolve().then(spy);
  }, 100);

  await vi.advanceTimersByTimeAsync(100);

  expect(spy).toHaveBeenCalledTimes(1);
});
