import { expect, test, vi } from "vitest";
import { read } from "./reader";

test("reads the fields normally", () => {
  expect(read()).toEqual({ known: true });
});

test("reads mocked fields in isolated modules", async () => {
  vi.resetModules();
  vi.doMock("./fields", () => ({
    fields: { known: false },
  }));
  const isolated = await import("./reader");
  expect(isolated.read()).toEqual({ known: false });
});
