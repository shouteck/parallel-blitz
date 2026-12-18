jest.useFakeTimers({
  // now leading
  now: new Date(1), // now trailing
});

jest.setTimeout(/* timeout value */ 1000);

test("timers", async () => {
  jest.advanceTimersByTime(10); // advance trailing
  await Promise.resolve(); // flush trailing
});
