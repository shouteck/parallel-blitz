import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@src": path.resolve(import.meta.dirname, "src"),
      "@utils": path.resolve(import.meta.dirname, "src/utils"),
      "@otherUtils": path.resolve(import.meta.dirname, "src/other-utils"),
    },
  },
  test: {
    environment: "node",
    clearMocks: false,
    include: [
      "**/*.{test,spec}.?(c|m)[jt]s?(x)",
      "**/__tests__/**/*.[jt]s?(x)",
    ],
  },
});
