import jsDefault from "../utils/js-edge";

test("javascript writable import", () => {
  jsDefault = 2;
  expect(jsDefault).toBeDefined();
});
