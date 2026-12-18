module.exports = {
  testEnvironment: "node",
  collectCoverageFrom: ["src/**/*.ts", "app.ts"],
  transform: {
    "^.+\\.ts$": "ts-jest",
  },
};
