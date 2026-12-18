import { expect, test, vi } from "vitest";
import edgeDefault from "../utils/edge";
import destructured from "../utils/destructured";
import caught from "../utils/caught";
import aliasEdge from "../utils/alias-edge";
import path from "node:path";

vi.mock("../utils/edge", async (importOriginal) => ({ ...(await importOriginal<object>()) }));

vi.mock("../utils/alias-edge.ts", () => ({ default: 1 }));

test("writable edge cases", () => {
  // @ts-ignore
  edgeDefault += 2;
  aliasEdge = 2;
  {
    let { destructured } = { destructured: 1 };
    destructured = 2;
  }
  try {
  } catch (caught) {
    caught = 2;
  }
  expect(path.sep).toBeDefined();
});
