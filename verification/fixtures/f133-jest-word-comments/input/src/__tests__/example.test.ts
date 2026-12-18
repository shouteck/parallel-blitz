describe("test jest", () => {
  // the worker jest runs in `node`.
  // keep the 1.5/3/6s waits out of the jest clock
  // which doesn't work in Jest's Node environment.
  // jest.fn(), @jest/globals import, 'ts-jest' string, `jest-dom` mention stay
  // unlike jest, vitest hoists vi.mock
  it("works", () => {
    expect(1).toBe(1);
  });
});
