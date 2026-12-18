/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  testEnvironment: "node",
  testPathIgnorePatterns: ["/node_modules/", "e2e/"],
  extensionsToTreatAsEsm: [".ts"],
  transform: {
    "^.+\.tsx?$": [
      "ts-jest",
      {
        useESM: true,
      },
    ],
  },
  moduleNameMapper: {
    "^(\.{1,2}/.*)\.js$": "$1",
  },
};
