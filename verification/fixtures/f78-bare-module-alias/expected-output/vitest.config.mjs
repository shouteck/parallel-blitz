import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "fastify/lib/Reply": "fastify/lib/reply",
      "@/sub/mod": path.resolve(import.meta.dirname, "src/sub/mod"),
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
