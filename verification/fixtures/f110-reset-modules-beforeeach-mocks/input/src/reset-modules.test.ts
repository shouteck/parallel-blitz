const mockManifest = {
  name: "guidepup",
  version: "1.0.0",
};

let existsSync;
let resolveCachePath;
let getOrcaInstallationPath;

beforeEach(async () => {
  jest.clearAllMocks();
  jest.resetModules();

  jest.mock("node:fs", () => ({ existsSync: jest.fn() }));
  jest.mock("../../../manifest.json", () => mockManifest);
  jest.mock("../../resolveCachePath", () => ({ resolveCachePath: jest.fn() }));

  ({ existsSync } = await import("node:fs"));
  ({ resolveCachePath } = await import("../../resolveCachePath"));
  ({ getOrcaInstallationPath } = await import("./getOrcaInstallationPath"));
});

test("resolves the installation path", () => {
  expect(getOrcaInstallationPath).toBeDefined();
});
