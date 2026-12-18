test("generated empty implementations", () => {
  const plain = jest.fn().mockImplementation();
  const once = jest.fn().mockImplementationOnce();
  const MockClient = jest.fn().mockImplementation();
  const customer = jest.fn().mockImplementation(() => {});
  const resettable = jest.fn(() => {});
  resettable.mockReset();
  expect(plain).toBeDefined();
  expect(once).toBeDefined();
  expect(MockClient).toBeDefined();
  expect(customer).toBeDefined();
});
