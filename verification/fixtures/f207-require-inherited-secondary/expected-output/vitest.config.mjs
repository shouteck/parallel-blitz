import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      { find: /^(.{1,2}\/.*).js$/, replacement: "$1" },
    ],
  },
  test: {
    environment: "node",
    clearMocks: false,
    include: [
      "**/__tests__/**/*.[jt]s?(x)",
      "**/?(*.)+(spec|test).[jt]s?(x)",
    ],
    exclude: [
      ...configDefaults.exclude,
      "**/e2e/**",
    ],
  },
});
