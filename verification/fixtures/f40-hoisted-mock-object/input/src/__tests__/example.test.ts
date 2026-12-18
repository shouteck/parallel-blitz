const mockObj = {
  send: jest.fn().mockResolvedValue(true),
  retries: 3,
  label: "ready",
};

jest.mock("../mod", () => ({
  send: mockObj.send,
}));

test("example", () => {
  expect(mockObj.label).toBe("ready");
});
