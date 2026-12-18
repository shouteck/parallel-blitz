import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

function writeRepo(root, jestConfig) {
  fs.mkdirSync(path.join(root, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "test/example.test.ts"),
    'test("x", () => {\n  expect(true).toBe(true);\n});\n',
  );
  fs.writeFileSync(path.join(root, "jest.config.js"), jestConfig);
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { types: ["node", "jest"] } }, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(root, "package.json"),
    `${JSON.stringify(
      {
        name: "ci-collect-coverage",
        private: true,
        version: "0.0.0",
        scripts: { test: "jest" },
        devDependencies: {
          "@types/jest": "^29.5.14",
          jest: "^29.7.0",
          "ts-jest": "^29.1.2",
          typescript: "^5.5.4",
        },
      },
      null,
      2,
    )}\n`,
  );
}

async function migrate(root, jestConfig) {
  writeRepo(root, jestConfig);
  const plan = await planMigration(root);
  await applyDeterministic(root, plan);
  return fs.readFileSync(path.join(root, "vitest.config.mjs"), "utf8");
}

async function expectComputedPlan(root, label, jestConfig) {
  writeRepo(root, jestConfig);
  let error = null;
  let plan;
  try {
    plan = await planMigration(root);
  } catch (caught) {
    error = caught;
  }
  const message = error instanceof Error ? error.message : null;
  assert.ok(
    message === null && plan?.computedJestConfig === "jest.config.js",
    `${label}: expected tentative computed-config plan, got ${message ?? String(plan?.computedJestConfig)}`,
  );
}

let base;
let sushiShape;
let direct;

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-ci-collect-coverage-")),
  );

  sushiShape = await migrate(
    path.join(base, "sushi-shape"),
    `const isCI = process.env.CI === 'true';
module.exports = {
  testEnvironment: 'node',
  collectCoverage: !isCI,
};
`,
  );

  direct = await migrate(
    path.join(base, "direct"),
    `module.exports = {
  testEnvironment: 'node',
  collectCoverage: process.env.CI !== 'true',
};
`,
  );
});

test("ci-collect-coverage: sushi shape preserves the CI binding before defineConfig", () => {
  assert.ok(
    sushiShape.startsWith(
      'import { defineConfig } from "vitest/config";\n\nconst isCI = process.env.CI === "true";\n\nexport default defineConfig({',
    ),
    `sushi shape header mismatch:\n${sushiShape}`,
  );
});

test("ci-collect-coverage: sushi shape uses enabled !isCI for coverage", () => {
  assert.ok(
    sushiShape.includes("      enabled: !isCI,\n"),
    "sushi shape does not use enabled: !isCI",
  );
});

test("ci-collect-coverage: direct form does not emit an isCI declaration", () => {
  assert.ok(
    !direct.includes("const isCI"),
    "direct form emitted a declaration",
  );
});

test("ci-collect-coverage: direct form emits the CI coverage expression", () => {
  assert.ok(
    direct.includes('      enabled: process.env.CI !== "true",\n'),
    `direct form enabled line mismatch:\n${direct}`,
  );
});

test("ci-collect-coverage: non-hoistable computed configs produce tentative computed plans", async () => {
  for (const [name, label, config] of [
    [
      "identifier-other-key",
      "identifier also used under another key",
      `const isCI = process.env.CI === 'true';
module.exports = {
  collectCoverage: !isCI,
  testTimeout: isCI ? 1 : 2,
};
`,
    ],
    [
      "let-binding",
      "let binding",
      `let isCI = process.env.CI === 'true';
module.exports = { collectCoverage: !isCI };
`,
    ],
    [
      "node-env",
      "NODE_ENV",
      `module.exports = { collectCoverage: process.env.NODE_ENV !== 'true' };
`,
    ],
    [
      "other-key",
      "computed value under another key",
      `module.exports = { testTimeout: process.env.CI === 'true' ? 1 : 2 };
`,
    ],
  ]) {
    await expectComputedPlan(path.join(base, name), label, config);
  }
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});
