import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: true,
    coverage: {
      enabled: true,
      provider: "v8",
      reportsDirectory: "coverage",
      reporter: [
        "clover",
        "json",
        "lcov",
        "text",
      ],
    },
    include: [
      "**/?(*.)spec.ts",
    ],
    exclude: [
      ...configDefaults.exclude,
      "**/e2e/**",
    ],
  },
});
