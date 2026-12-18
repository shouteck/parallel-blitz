import { test } from "vitest";

test("slow", async () => {
  await new Promise((resolve) => setTimeout(resolve, 1100));
});
