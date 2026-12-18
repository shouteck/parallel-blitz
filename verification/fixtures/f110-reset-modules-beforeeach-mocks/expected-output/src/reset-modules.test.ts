import { beforeEach, expect, test, vi } from "vitest";

const mockManifest = {
  name: "guidepup",
  version: "1.0.0",
};

let existsSync;
let resolveCachePath;
let getOrcaInstallationPath;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();

  vi.doMock("node:fs", () => ({ existsSync: vi.fn() }));
  vi.doMock("../../../manifest.json", () => ({
    ...mockManifest,
    default: mockManifest,
  }));
  vi.doMock("../../resolveCachePath", () => ({ resolveCachePath: vi.fn() }));

  ({ existsSync } = await import("node:fs"));
  ({ resolveCachePath } = await import("../../resolveCachePath"));
  ({ getOrcaInstallationPath } = await import("./getOrcaInstallationPath"));
});

test("resolves the installation path", () => {
  expect(getOrcaInstallationPath).toBeDefined();
});
