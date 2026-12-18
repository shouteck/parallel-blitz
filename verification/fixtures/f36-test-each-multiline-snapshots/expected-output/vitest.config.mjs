import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: false,
    taskTitleValueFormatTruncate: 0,
    include: [
      "**/*.{test,spec}.?(c|m)[jt]s?(x)",
      "**/__tests__/**/*.[jt]s?(x)",
    ],
  },
});
