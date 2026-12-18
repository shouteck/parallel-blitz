import { expect, test } from "vitest";

test("creates an element", () => {
  const element = document.createElement("div");
  expect(element.tagName).toBe("DIV");
});
