import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: path.join(import.meta.dirname, "node_modules/.vite"),
  resolve: {
    preserveSymlinks: false,
  },
  test: {
    environment: "node",
    include: [
      "**/__tests__/**/*.[jt]s?(x)",
      "**/?(*.)+(spec|test).[tj]s?(x)",
    ],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/__fixtures__/**",
    ],
    // Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.
  },
});
