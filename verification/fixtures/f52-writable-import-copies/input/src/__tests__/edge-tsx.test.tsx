import tsxDefault from "../utils/tsx-edge";
import path from "node:path";

test("tsx writable edge", () => {
  // @ts-ignore
  tsxDefault++;
  const element = <div />;
  expect(element).toBeDefined();
  expect(path.sep).toBeDefined();
});
