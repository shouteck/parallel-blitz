test("flushes promise timer callbacks", async () => {
  jest.useFakeTimers();
  const spy = jest.fn();

  setTimeout(() => {
    Promise.resolve().then(spy);
  }, 100);

  jest.advanceTimersByTime(100);
  await Promise.resolve();

  expect(spy).toHaveBeenCalledTimes(1);
});
