import { expect, test, vi } from "vitest";
import jsDefault from "../utils/js-edge";

vi.mock("../utils/js-edge", async (importOriginal) => ({ ...(await importOriginal()) }));

test("javascript writable import", () => {
  jsDefault = 2;
  expect(jsDefault).toBeDefined();
});
