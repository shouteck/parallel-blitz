const promiseMock: jest.Mock<Promise<Response>> = jest.fn();
const typedMock: jest.Mock<number, [string]> = jest.fn();
const alreadyTyped: jest.Mock<(value: string) => number> = jest.fn();

test("example", () => {
  expect(promiseMock).toBeDefined();
  expect(typedMock).toBeDefined();
  expect(alreadyTyped).toBeDefined();
});
