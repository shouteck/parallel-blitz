import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "packages/file",
      {
        test: {
          name: "inline-project",
          environment: "node",
          include: ["inline/**/*.test.js"],
        },
      },
    ],
  },
});
