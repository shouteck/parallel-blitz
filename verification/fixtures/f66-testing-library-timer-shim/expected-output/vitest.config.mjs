import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    clearMocks: false,
    include: [
      "**/*.{test,spec}.?(c|m)[jt]s?(x)",
      "**/__tests__/**/*.[jt]s?(x)",
    ],
    setupFiles: [
      "vitest.mocks.mjs",
      "vitest.testing-library-timers.mjs",
      "src/test-setup.ts",
    ],
  },
});
