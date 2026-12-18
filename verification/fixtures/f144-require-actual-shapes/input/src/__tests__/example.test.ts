import { helperRealFs } from "./helpers/panel";

jest.mock("fs", () => ({
  readFileSync: jest.requireActual("fs").readFileSync,
  existsSync: jest.fn(),
}));

jest.mock("../../routes", () => {
  const router = jest.requireActual("express").Router();
  router.use(() => undefined);
  return router;
});

const realFs = jest.requireActual<typeof import("fs")>("fs");

test("requireActual shapes", () => {
  expect(realFs.readFileSync).toBeTypeOf("function");
  expect(helperRealFs.readFileSync).toBeTypeOf("function");
});
