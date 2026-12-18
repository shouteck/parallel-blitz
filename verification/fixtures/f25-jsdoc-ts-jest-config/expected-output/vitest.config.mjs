import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: false,
    coverage: {
      enabled: true,
      provider: "istanbul",
      reportsDirectory: "coverage",
      reporter: [
        "clover",
        "json",
        "lcov",
        "text",
      ],
      include: [
        "src/**/*.ts",
      ],
      thresholds: {
        branches: 80,
        functions: 80,
        lines: 80,
        statements: -10,
      },
    },
    include: [
      "**/*.{test,spec}.?(c|m)[jt]s?(x)",
      "**/__tests__/**/*.[jt]s?(x)",
    ],
  },
});
