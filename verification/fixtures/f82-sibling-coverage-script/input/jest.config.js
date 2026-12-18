module.exports = {
  testEnvironment: "node",
  coverageProvider: "v8",
  collectCoverageFrom: ["src/**/*.ts", "!src/**/index.ts"],
  transform: {
    "^.+\\.ts$": "ts-jest",
  },
};
