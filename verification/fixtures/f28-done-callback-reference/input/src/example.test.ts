it("uses callback references", (done) => {
  neurosity.focus().subscribe({
    next: (focus) => {
      expect(focus).toBe(true);
      done();
    },
    error: done,
  });
  errors.subscribe({
    next: () => {
      done(new Error("boom"));
    },
    error: done,
  });
});
