import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));
const escapedRoot = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Checks that install packages or run real test suites. They run in their own
// processes with no time limit; everything else shares worker threads. Add a
// new check here when it installs packages or runs a real test suite.
const integration = [
  "verification/engine/computed-config/check.mjs",
  "verification/engine/jest-fn-global/check.mjs",
  "verification/engine/workspace-config-gen/check.mjs",
  "verification/runner/biome-style/check.mjs",
  "verification/runner/eslint-projectservice-ignore/check.mjs",
  "verification/runner/lint-config-mutations/check.mjs",
  "verification/runner/lockfile-less/check.mjs",
  "verification/runner/older-jest-javascript/check.mjs",
  "verification/runner/pretest-build/check.mjs",
  "verification/runner/style-hoisted-workspace/check.mjs",
  "verification/runner/workspace-package/check.mjs",
  "verification/verifier/count-projects/check.mjs",
  "verification/verifier/count-runner/check.mjs",
  "verification/verifier/esm-node-options/check.mjs",
  "verification/verifier/gate0-resolution/check.mjs",
  "verification/verifier/workspace-package-root/check.mjs",
];

export default defineConfig({
  test: {
    maxWorkers: Math.max(1, os.availableParallelism() - 1),
    server: {
      deps: {
        external: [new RegExp(`^${escapedRoot}/dist/`)],
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "checks",
          include: [
            "verification/canary/*-check.mjs",
            "verification/*/*/check.mjs",
          ],
          exclude: integration,
          pool: "threads",
          isolate: false,
          // Only a guard against a hung check, never a speed bar.
          testTimeout: 15 * 60 * 1000,
          hookTimeout: 15 * 60 * 1000,
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: integration,
          pool: "forks",
          isolate: true,
          testTimeout: 0,
          hookTimeout: 0,
        },
      },
    ],
  },
});
