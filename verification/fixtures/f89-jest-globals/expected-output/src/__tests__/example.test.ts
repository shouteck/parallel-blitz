import { expect, test } from "vitest";

test("reads injected globals", () => {
  expect(HAS_FAVICON_API).toBe(false);
  expect(API_URL).toBe("http://x");
});
