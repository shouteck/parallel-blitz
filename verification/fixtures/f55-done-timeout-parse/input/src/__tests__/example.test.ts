describe("done wrappers", () => {
  it("times out", (done) => {
    stream.subscribe({
      next: () => {
        done();
      },
      error: done,
    });
  }, 10000);

  it("also waits", (done) => {
    other.subscribe({
      next: () => {
        done();
      },
      error: done,
    });
  });
});
