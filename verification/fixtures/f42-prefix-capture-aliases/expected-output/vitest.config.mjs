import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@domain": path.resolve(import.meta.dirname, "src/domain"),
    },
  },
  test: {
    environment: "node",
    clearMocks: false,
    include: [
      "**/__tests__/**/*.test.ts",
    ],
  },
});
