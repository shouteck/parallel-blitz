import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@actions/http-client/auth": path.resolve(import.meta.dirname, "src/__mocks__/@actions/http-client/auth.ts"),
    },
  },
  test: {
    environment: "node",
    clearMocks: false,
    include: [
      "**/__tests__/**/*.test.ts",
    ],
    setupFiles: [
      "vitest.mocks.mjs",
    ],
  },
});
