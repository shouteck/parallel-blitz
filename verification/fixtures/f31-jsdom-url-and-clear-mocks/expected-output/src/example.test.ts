import { expect, test } from "vitest";

test("location", () => {
  expect(window.location.toString()).toBe("http://localhost/");
});
