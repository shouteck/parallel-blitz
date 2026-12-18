import { expect, test, vi } from "vitest";
import crlfDefault from "../utils/crlf-edge";
import path from "node:path";

vi.mock("../utils/crlf-edge", async (importOriginal) => ({ ...(await importOriginal<object>()) }));

test("crlf writable edge", () => {
  // @ts-ignore
  crlfDefault = 2;
  expect(path.sep).toBeDefined();
});
