module.exports = {
  testEnvironment: "node",
  collectCoverageFrom: ["src/**/*.ts", "app.ts"],
  coverageDirectory: "coverage",
  coveragePathIgnorePatterns: [
    "<rootDir>/dist/",
    "<rootDir>/node_modules/",
    "<rootDir>/website/",
    "<rootDir>/scripts/",
    "<rootDir>/rollup.config.js",
  ],
  transform: {
    "^.+\\.ts$": "ts-jest",
  },
};
