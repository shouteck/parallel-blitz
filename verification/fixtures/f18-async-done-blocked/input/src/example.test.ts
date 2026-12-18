test("async done", async (done) => {
  await Promise.resolve();
  done();
});
