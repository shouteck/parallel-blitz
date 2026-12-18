describe("math", () => {
  it("uses a fn", () => {
    const double = jest.fn((x: number) => x * 2).mockReturnValue(4);

    expect(double(2)).toBe(4);
    expect(double).toHaveBeenCalledWith(2);
  });
});
