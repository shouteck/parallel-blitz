import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
function writeRepo(root, extra = {}) {
  fs.mkdirSync(path.join(root, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "test/example.test.ts"),
    'test("x", () => {\n  expect(true).toBe(true);\n});\n',
  );
  fs.writeFileSync(
    path.join(root, "jest.config.js"),
    'export default { testEnvironment: "node" };\n',
  );
  writeJson(path.join(root, "tsconfig.json"), {
    compilerOptions: { types: ["node", "jest"] },
  });
  writeJson(path.join(root, "package.json"), {
    name: "node18-vitest3",
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: { test: "jest" },
    devDependencies: {
      "@types/jest": "^29.5.14",
      jest: "^29.7.0",
      "ts-jest": "^29.1.2",
      typescript: "^5.5.4",
      ...extra,
    },
  });
}
async function migrate(root, options) {
  const plan = await planMigration(root, options);
  const result = await applyDeterministic(root, plan);
  return {
    pkg: JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")),
    result,
    plan,
  };
}

let base;
let root;
let run;
let cov;
let covRun;
let covConfig;
let cov4;
let cov4Config;
let covFrom;
let covFromConfig;
let plain;
let plainRun;
let existing;
let existingRun;
let projects;
let projectsError;

beforeAll(async () => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pb-node18-")));

  root = path.join(base, "node18");

  writeRepo(root);

  run = await migrate(root, { minCiNodeMajor: 18 });
});

test("node18-vitest3: case 1 18", () => {
  assert.equal(
    run.plan.minCiNodeMajor,
    18,
    "minCiNodeMajor was not carried on the plan",
  );
});

test("node18-vitest3: case 2 ~3.1.4", () => {
  assert.equal(
    run.pkg.devDependencies.vitest,
    "~3.1.4",
    `vitest range ${run.pkg.devDependencies.vitest}`,
  );
});

test("node18-vitest3: case 3 undefined", () => {
  assert.equal(
    run.pkg.devDependencies.vite,
    undefined,
    `unexpected vite range ${run.pkg.devDependencies.vite}`,
  );
});

test("node18-vitest3: case 4 ~3.1.4", async () => {
  cov = path.join(base, "coverage");

  writeRepo(cov);

  cov &&
    fs.writeFileSync(
      path.join(cov, "jest.config.js"),
      'export default { testEnvironment: "node", collectCoverage: true };\n',
    );

  covRun = await migrate(cov, { minCiNodeMajor: 18, ciCoverage: true });

  assert.equal(
    covRun.pkg.devDependencies["@vitest/coverage-istanbul"],
    "~3.1.4",
    `coverage range ${covRun.pkg.devDependencies["@vitest/coverage-istanbul"]}`,
  );
});

test("node18-vitest3: case 5 undefined", () => {
  assert.equal(
    covRun.pkg.devDependencies.vite,
    undefined,
    `unexpected coverage vite range ${covRun.pkg.devDependencies.vite}`,
  );
});

test("node18-vitest3: case 6 Vitest 3 coverage config did emit all:false", () => {
  covConfig = fs.readFileSync(path.join(cov, "vitest.config.mjs"), "utf8");

  assert.ok(
    covConfig.includes("      all: false,\n"),
    `Vitest 3 coverage config did not emit all:false:\n${covConfig}`,
  );
});

test("node18-vitest3: Vitest 4 coverage config omits all:false", async () => {
  cov4 = path.join(base, "coverage-vitest4");

  writeRepo(cov4);

  fs.writeFileSync(
    path.join(cov4, "jest.config.js"),
    'export default { testEnvironment: "node", collectCoverage: true };\n',
  );

  await migrate(cov4, { ciCoverage: true });

  cov4Config = fs.readFileSync(path.join(cov4, "vitest.config.mjs"), "utf8");

  assert.ok(
    !cov4Config.includes("      all: false,\n"),
    `Vitest 4 coverage config emitted all:false:\n${cov4Config}`,
  );
});

test("node18-vitest3: collectCoverageFrom coverage config omits all:false", async () => {
  covFrom = path.join(base, "coverage-from");

  writeRepo(covFrom);

  fs.writeFileSync(
    path.join(covFrom, "jest.config.js"),
    'export default { testEnvironment: "node", collectCoverage: true, collectCoverageFrom: ["src/**/*.ts"] };\n',
  );

  await migrate(covFrom, { minCiNodeMajor: 18, ciCoverage: true });

  covFromConfig = fs.readFileSync(
    path.join(covFrom, "vitest.config.mjs"),
    "utf8",
  );

  assert.ok(
    !covFromConfig.includes("      all: false,\n"),
    `collectCoverageFrom coverage config emitted all:false:\n${covFromConfig}`,
  );
});

test("node18-vitest3: case 9 ^5.1.2", async () => {
  plain = path.join(base, "plain");

  writeRepo(plain);

  plainRun = await migrate(plain);

  assert.equal(
    plainRun.pkg.devDependencies.vitest,
    "^5.1.2",
    `default vitest range ${plainRun.pkg.devDependencies.vitest}`,
  );
});

test("node18-vitest3: case 10 ^8.4.4", () => {
  assert.equal(
    plainRun.pkg.devDependencies.vite,
    "^8.4.4",
    "default run did not add the Vitest 5 vite peer",
  );
});

test("node18-vitest3: case 11 ^7.0.0", async () => {
  existing = path.join(base, "existing");

  writeRepo(existing, { vite: "^7.0.0" });

  existingRun = await migrate(existing, { minCiNodeMajor: 18 });

  assert.equal(
    existingRun.pkg.devDependencies.vite,
    "^7.0.0",
    "existing vite was rewritten",
  );
});

test("node18-vitest3: case 12 Vite 7 notice is present", () => {
  assert.ok(
    existingRun.result.notices.some((x) => x.includes("Vite 7")),
    `missing Vite 7 notice: ${existingRun.result.notices.join(";")}`,
  );
});

test("node18-vitest3: case 13 projects refusal matches", async () => {
  projects = path.join(base, "projects");

  writeRepo(projects);

  fs.writeFileSync(
    path.join(projects, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );

  fs.writeFileSync(
    path.join(projects, "jest.config.js"),
    'export default { projects: [{ testEnvironment: "node", testMatch: ["**/test/**/*.test.ts"] }] };\n',
  );

  projectsError = null;

  try {
    await planMigration(projects, { minCiNodeMajor: 18 });
  } catch (error) {
    projectsError = error;
  }

  assert.ok(
    projectsError?.reason === "unsupported-config" &&
      projectsError.message ===
        "CI tests Node 18 and the migration needs Vitest 3.2+ (test.projects)",
    `projects refusal mismatch: ${String(projectsError?.stack ?? projectsError)}`,
  );
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});
