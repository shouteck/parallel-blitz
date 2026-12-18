import { actualFs } from "./helpers";

type Config = { coverageThreshold: { global: Record<string, number> } };
type Store = { ready: boolean };

describe("coverage", () => {
  it("reads the jest config", () => {
    const config = jest.requireActual<Config>("../../jest.config.js");
    expect(config.coverageThreshold.global.lines).toBeGreaterThanOrEqual(60);
  });

  it("reads a store index and a package", () => {
    const store = jest.requireActual<Store>("../store/index");
    const fs = jest.requireActual<typeof import("fs")>("fs");
    expect(store.ready).toBe(true);
    expect(fs).not.toBe(actualFs);
  });
});
