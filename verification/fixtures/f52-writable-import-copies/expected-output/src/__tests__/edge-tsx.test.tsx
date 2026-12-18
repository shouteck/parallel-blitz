import { expect, test, vi } from "vitest";
import tsxDefault from "../utils/tsx-edge";
import path from "node:path";

vi.mock("../utils/tsx-edge", async (importOriginal) => ({ ...(await importOriginal<object>()) }));

test("tsx writable edge", () => {
  // @ts-ignore
  tsxDefault++;
  const element = <div />;
  expect(element).toBeDefined();
  expect(path.sep).toBeDefined();
});
