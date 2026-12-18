import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.
    include: [
      "**/*?spec?ts",
      "**/*?spec/ts",
      "**/spec?ts",
      "**/spec/ts",
    ],
  },
});
