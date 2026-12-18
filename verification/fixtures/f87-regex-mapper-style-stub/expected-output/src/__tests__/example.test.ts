import { expect, test } from "vitest";
import { value } from "@/sub/mod";
import "./button.css";

test("example", () => {
  expect(value).toBe(1);
});
