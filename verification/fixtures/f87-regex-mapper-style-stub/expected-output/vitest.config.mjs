import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(import.meta.dirname, "src") },
      { find: /^.*\.(css|less)$/, replacement: path.resolve(import.meta.dirname, "test/styleStub.js") },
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
