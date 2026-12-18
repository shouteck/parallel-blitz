module.exports = {
  clearMocks: true,
  moduleFileExtensions: ["js", "ts"],
  testMatch: ["**/*.test.ts"],
  transform: {
    "^.+\.ts$": "ts-jest",
  },
  verbose: true,
  collectCoverage: true,
  coverageDirectory: ".coverage",
  collectCoverageFrom: [
    "**/src/**/*.ts",
    "!**/node_modules/**",
    "!**/tests/**",
  ],
  coverageReporters: ["clover", "json-summary", "html"],
  coveragePathIgnorePatterns: ["tests"],
};
