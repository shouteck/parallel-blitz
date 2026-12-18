import { vi } from "vitest";

vi.mock("../src/configured", async (importOriginal) => {
  let actual = await importOriginal<typeof import("../src/configured")>();
  const other = await vi.importActual<typeof import("../src/other")>("../src/other");
  actual = { ...actual, extra: true };
  return { ...actual, other };
});
