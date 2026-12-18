import { coverageConfigDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: false,
    coverage: {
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
        "app.ts",
      ],
      exclude: [
        ...coverageConfigDefaults.exclude,
        "dist/**",
        "website/**",
        "scripts/**",
        "rollup.config.js*",
        "rollup.config.js*/**",
      ],
    },
    include: [
      "**/*.{test,spec}.?(c|m)[jt]s?(x)",
      "**/__tests__/**/*.[jt]s?(x)",
    ],
  },
});
