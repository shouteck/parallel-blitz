beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

test("fake timers", () => {
  expect(setTimeout).toBeDefined();
});
