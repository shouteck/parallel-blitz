import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: false,
    taskTitleValueFormatTruncate: 0,
    include: [
      "**/__tests__/**/*.test.ts",
    ],
  },
});
