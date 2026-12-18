const now = new Date("2024-01-01T00:00:00Z");

beforeEach(() => {
  jest.useFakeTimers({ now });
});

afterEach(() => {
  jest.useRealTimers();
});

test("system date", () => {
  expect(Date.now()).toBe(now.getTime());
});
