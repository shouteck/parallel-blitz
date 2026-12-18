import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 15000,
    hookTimeout: 15000,
    clearMocks: false,
    fileParallelism: false,
    include: [
      "**/__tests__/**/*.test.ts",
    ],
  },
});
