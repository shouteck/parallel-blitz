export default {
  testEnvironment: "node",
  moduleNameMapper: {
    "^@src/(.*)$": "<rootDir>/src/$1",
    "^@utils/(.*)$": "<rootDir>/src/utils/$1",
    "^@otherUtils/(.*)$": "<rootDir>/src/other-utils/$1",
  },
};
