test("conditional done", (done) => {
  stream.subscribe({
    next: () => {
      if (count === 2) {
        done();
      }
    },
  });
});
