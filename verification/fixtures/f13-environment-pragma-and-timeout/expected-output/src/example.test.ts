/**
 * @vitest-environment jsdom
 */

import { expect, test, vi } from "vitest";

vi.setConfig({
  testTimeout: 10_000,
  hookTimeout: 10_000,
});

test("dom timeout", () => {
  expect(document.body).toBeDefined();
});
