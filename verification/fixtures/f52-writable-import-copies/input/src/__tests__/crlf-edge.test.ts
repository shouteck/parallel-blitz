import crlfDefault from "../utils/crlf-edge";
import path from "node:path";

test("crlf writable edge", () => {
  // @ts-ignore
  crlfDefault = 2;
  expect(path.sep).toBeDefined();
});
