import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: false,
    include: [
      "**/__tests__/**/*.test.ts",
    ],
    globalSetup: ["vitest.global-setup.mjs"],
  },
});
