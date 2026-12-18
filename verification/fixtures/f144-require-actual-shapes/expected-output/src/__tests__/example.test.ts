import { expect, test, vi } from "vitest";
import { helperRealFs } from "./helpers/panel";

vi.mock("fs", async (importOriginal) => ({
  readFileSync: (await importOriginal<typeof import("fs")>()).readFileSync,
  existsSync: vi.fn(),
}));

vi.mock("../../routes", async () => {
  const router = (
    await vi.importActual<typeof import("express")>("express")
  ).Router();
  router.use(() => undefined);
  return router;
});

const realFs = await vi.importActual<typeof import("fs")>("fs");

test("requireActual shapes", () => {
  expect(realFs.readFileSync).toBeTypeOf("function");
  expect(helperRealFs.readFileSync).toBeTypeOf("function");
});
