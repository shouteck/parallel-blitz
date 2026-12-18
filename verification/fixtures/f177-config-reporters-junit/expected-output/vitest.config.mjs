import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    reporters: [
      "default",
      "junit",
    ],
    outputFile: {
      junit: "junit.xml",
    },
    clearMocks: false,
    include: [
      "**/*.{test,spec}.?(c|m)[jt]s?(x)",
      "**/__tests__/**/*.[jt]s?(x)",
    ],
  },
});
