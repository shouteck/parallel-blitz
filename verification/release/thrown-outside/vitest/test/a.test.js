import { expect, test } from "vitest";

test("outside callback", async () => {
  const x = await import("../src/x");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(x.value).toBe(1);
});
