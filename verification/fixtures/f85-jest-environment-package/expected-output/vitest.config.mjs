import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    environmentOptions: {
      jsdom: {
        url: "http://localhost/",
      },
    },
    clearMocks: false,
    include: [
      "**/__tests__/**/*.test.ts",
    ],
  },
});
