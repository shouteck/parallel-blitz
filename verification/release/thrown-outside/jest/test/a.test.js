test("outside callback", async () => {
  require("../src/x");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(require("../src/x").value).toBe(1);
});
