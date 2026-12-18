import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "settings": path.resolve(import.meta.dirname, "src/settings"),
      "shared": path.resolve(import.meta.dirname, "src/shared"),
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
