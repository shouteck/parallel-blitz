module.exports = {
  clearMocks: true,
  collectCoverage: true,
  coverageProvider: "v8",
  testMatch: ["**/?(*.)spec.ts"],
  testEnvironment: "node",
  testPathIgnorePatterns: ["/node_modules/", "/e2e/"],
};
