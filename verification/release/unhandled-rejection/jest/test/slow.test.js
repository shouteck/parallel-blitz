// A second, slow test file keeps Jest on worker processes.
test("slow", async () => {
  await new Promise((resolve) => setTimeout(resolve, 1100));
});
