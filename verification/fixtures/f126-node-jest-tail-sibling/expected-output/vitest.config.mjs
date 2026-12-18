import { coverageConfigDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: true,
    // Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.
    coverage: {
      enabled: true,
      provider: "istanbul",
      reportsDirectory: ".coverage",
      reporter: [
        "json-summary",
        "text",
        "html",
        "lcov",
      ],
      include: [
        "**/src/**/*.ts",
      ],
      exclude: [
        ...coverageConfigDefaults.exclude,
        "**/node_modules/**",
        "**/tests/**",
        "**/*tests*",
        "**/*tests*/**",
      ],
    },
    include: [
      "**/*.test.ts",
    ],
  },
});
