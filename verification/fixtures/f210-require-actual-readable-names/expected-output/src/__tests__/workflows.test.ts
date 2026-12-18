import { beforeAll, describe, expect, it, vi } from "vitest";
import { actualFs } from "./helpers";

type Config = { coverageThreshold: { global: Record<string, number> } };
type Store = { ready: boolean };

describe("coverage", () => {
  let actualJestConfig: Config;

  beforeAll(async () => {
    actualJestConfig = await vi.importActual<Config>("../../jest.config.js");
  });

  let actualStore: Store;

  beforeAll(async () => {
    actualStore = await vi.importActual<Store>("../store/index");
  });

  let actualFs1: typeof import("fs");

  beforeAll(async () => {
    actualFs1 = await vi.importActual<typeof import("fs")>("fs");
  });

  it("reads the vitest config", () => {
    const config = actualJestConfig;
    expect(config.coverageThreshold.global.lines).toBeGreaterThanOrEqual(60);
  });

  it("reads a store index and a package", () => {
    const store = actualStore;
    const fs = actualFs1;
    expect(store.ready).toBe(true);
    expect(fs).not.toBe(actualFs);
  });
});
