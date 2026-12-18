import { type Mock, expect, test, vi } from "vitest";

vi.mock("../../debug", () => {
  const debug = vi.fn();
  return { base: { extend: () => debug } };
});

const debug = base.extend("test") as unknown as Mock;

test("uses the top-level debug binding", () => {
  expect(debug).toBeDefined();
});
