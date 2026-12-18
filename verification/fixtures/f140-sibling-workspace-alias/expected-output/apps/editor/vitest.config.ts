import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: path.join(import.meta.dirname, "node_modules/.vite"),
  resolve: {
    preserveSymlinks: false,
    alias: [
      { find: "@shared", replacement: path.resolve(import.meta.dirname, "../../packages/shared/src") },
      { find: "@", replacement: path.resolve(import.meta.dirname, "src") },
      { find: /^.*\.(css|scss)$/, replacement: "identity-obj-proxy" },
      { find: "lodash-es", replacement: "lodash" },
    ],
  },
  test: {
    environment: "node",
    include: [
      "**/__tests__/**/*.test.ts",
    ],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/__fixtures__/**",
    ],
    // Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.
  },
});
