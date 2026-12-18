import { vi } from "vitest";

vi.mock("../factory", async (importOriginal) => {
  // requireActual leading
  const actual = await /* requireActual call */ importOriginal<typeof import("../factory")>(); // requireActual trailing
  return { ...actual };
});

vi.mock("../partial", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../partial")>();

  return {
    // spread leading
    ...actual, // spread trailing

    extra: 1,
  };
});
