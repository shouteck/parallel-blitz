import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "apps/editor",
      {
        test: {
          environment: "node",
          include: [
            "apps/editor/src/**/*.spec.ts?(x)",
            "packages/shared/**/*.spec.ts?(x)",
          ],
          exclude: [
            ...configDefaults.exclude,
            "apps/editor/**",
          ],
        },
      },
    ],
  },
});
