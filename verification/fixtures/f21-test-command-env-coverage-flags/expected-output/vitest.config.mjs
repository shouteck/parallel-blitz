import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: false,
    // Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.
    coverage: {
      provider: "v8",
      reporter: [
        "clover",
        "json",
        "lcov",
        "text",
      ],
    },
    include: [
      "**/*.{test,spec}.?(c|m)[jt]s?(x)",
      "**/__tests__/**/*.[jt]s?(x)",
    ],
  },
});
