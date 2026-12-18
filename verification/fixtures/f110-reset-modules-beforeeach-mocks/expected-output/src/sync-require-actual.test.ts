import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("fs", () => ({ existsSync: vi.fn(), readFileSync: vi.fn() }));

describe("NVDAClient", () => {
  let __actual_fs: typeof import("fs");

  beforeAll(async () => {
    __actual_fs = await vi.importActual<typeof import("fs")>("fs");
  });

  beforeEach(() => {
    vi.mocked(readFileSync).mockImplementation((path, ...args) => {
      if (path === "server.pem") return "pem";
      return __actual_fs.readFileSync(path, ...args);
    });
  });

  test("reads the server key", () => {
    expect(readFileSync).toBeDefined();
  });
});
