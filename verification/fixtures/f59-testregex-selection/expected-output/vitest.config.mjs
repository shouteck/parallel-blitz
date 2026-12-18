import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    clearMocks: false,
    include: [
      "**/__tests__/**/*.js",
      "**/__tests__/**/*.jsx",
      "**/__tests__/**/*.ts",
      "**/__tests__/**/*.tsx",
      "**/*.test.js",
      "**/*.test.jsx",
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.spec.js",
      "**/*.spec.jsx",
      "**/*.spec.ts",
      "**/*.spec.tsx",
      "**/test.js",
      "**/test.jsx",
      "**/test.ts",
      "**/test.tsx",
      "**/spec.js",
      "**/spec.jsx",
      "**/spec.ts",
      "**/spec.tsx",
    ],
  },
});
