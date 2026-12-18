describe("nested mock", () => {
  jest.mock("./api");

  it("runs", () => {
    expect(true).toBe(true);
  });
});
