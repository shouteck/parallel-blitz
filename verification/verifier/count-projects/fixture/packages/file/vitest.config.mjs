import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "file-project",
    environment: "node",
    include: ["src/**/*.test.js"],
  },
});
