import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("fs", () => ({ existsSync: vi.fn(), readFileSync: vi.fn() }));

describe("NVDAClient", () => {
  let actualFs: typeof import("fs");

  beforeAll(async () => {
    actualFs = await vi.importActual<typeof import("fs")>("fs");
  });

  beforeEach(() => {
    vi.mocked(readFileSync).mockImplementation((path, ...args) => {
      if (path === "server.pem") return "pem";
      return actualFs.readFileSync(path, ...args);
    });
  });

  test("reads the server key", () => {
    expect(readFileSync).toBeDefined();
  });
});
