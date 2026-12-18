import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: false,
    include: [
      "**/__tests__/**/*.[jt]s?(x)",
      "**/?(*.)+(spec|test).[jt]s?(x)",
    ],
    exclude: [
      ...configDefaults.exclude,
      "**/dist/**",
      "build*",
      "build*/**",
    ],
  },
});
