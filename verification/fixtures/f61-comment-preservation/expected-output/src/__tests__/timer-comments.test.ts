import { test, vi } from "vitest";

vi.useFakeTimers({
  // now leading
  now: new Date(1), // now trailing
});

vi.setConfig({
  testTimeout: /* timeout value */ 1000,
  hookTimeout: 1000,
});

test("timers", async () => {
  await vi.advanceTimersByTimeAsync(10); // advance trailing
  await Promise.resolve(); // flush trailing
});
