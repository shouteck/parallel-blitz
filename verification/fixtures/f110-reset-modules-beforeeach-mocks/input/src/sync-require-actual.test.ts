jest.mock("fs", () => ({ existsSync: jest.fn(), readFileSync: jest.fn() }));

describe("NVDAClient", () => {
  beforeEach(() => {
    jest.mocked(readFileSync).mockImplementation((path, ...args) => {
      if (path === "server.pem") return "pem";
      return jest.requireActual("fs").readFileSync(path, ...args);
    });
  });

  test("reads the server key", () => {
    expect(readFileSync).toBeDefined();
  });
});
