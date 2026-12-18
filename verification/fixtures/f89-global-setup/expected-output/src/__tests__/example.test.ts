import { expect, test } from "vitest";

test("global setup ran", () => {
  expect(process.env.TZ).toBe("America/New_York");
});
