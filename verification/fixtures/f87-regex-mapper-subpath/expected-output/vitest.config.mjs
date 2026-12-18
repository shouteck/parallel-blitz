import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      { find: /^#\/(.*)\.js$/, replacement: path.resolve(import.meta.dirname, "src/$1") },
    ],
  },
  test: {
    environment: "node",
    clearMocks: false,
    include: [
      "**/__tests__/**/*.test.ts",
    ],
  },
});
