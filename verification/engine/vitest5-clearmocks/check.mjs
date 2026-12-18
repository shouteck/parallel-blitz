import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  discoverWorkspacePackages,
  generatePackageVitestConfig,
  planMigration,
} from "../../../dist/engine/index.js";

// Vitest 5 defaults clearMocks to true; Jest defaults it to false. When the
// migration targets Vitest 5 or later, the generated config keeps Jest's
// behaviour with `clearMocks: false` unless the Jest config set it to true.

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function jestConfigSource(clearMocks) {
  return clearMocks
    ? 'export default { testEnvironment: "node", clearMocks: true };\n'
    : 'export default { testEnvironment: "node" };\n';
}

function writeJestPackage(packageRoot, name, clearMocks, devDependencies = {}) {
  writeJson(path.join(packageRoot, "package.json"), {
    name,
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: { test: "jest" },
    devDependencies: {
      "@types/jest": "29.5.14",
      jest: "29.7.0",
      "ts-jest": "29.1.2",
      typescript: "5.5.4",
      ...devDependencies,
    },
  });
  fs.writeFileSync(
    path.join(packageRoot, "jest.config.js"),
    jestConfigSource(clearMocks),
  );
  writeJson(path.join(packageRoot, "tsconfig.json"), {
    compilerOptions: { types: ["node", "jest"] },
  });
  const testFile = path.join(packageRoot, "test/example.test.ts");
  fs.mkdirSync(path.dirname(testFile), { recursive: true });
  fs.writeFileSync(
    testFile,
    'test("example", () => {\n  expect(true).toBe(true);\n});\n',
  );
}

// Migrates one package of a pnpm workspace whose catalog pins `vitest`, so
// the migration writes `catalog:` and the major comes from the catalog.
async function migrateCatalogPackage(name, catalogVitest, clearMocks) {
  const root = path.join(base, name);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, "pnpm-workspace.yaml"),
    `packages:\n  - packages/*\ncatalog:\n  vitest: ${catalogVitest}\n`,
  );
  const packageRoot = path.join(root, "packages/app");
  writeJestPackage(packageRoot, "app", clearMocks);
  const plan = await planMigration(packageRoot);
  await applyDeterministic(packageRoot, plan);
  return {
    pkg: JSON.parse(
      fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    ),
    config: fs.readFileSync(
      path.join(packageRoot, "vitest.config.mjs"),
      "utf8",
    ),
  };
}

async function migrateStandalone(name) {
  const root = path.join(base, name);
  writeJestPackage(root, name, false);
  const plan = await planMigration(root);
  await applyDeterministic(root, plan);
  return fs.readFileSync(path.join(root, "vitest.config.mjs"), "utf8");
}

// Generates a package config through the workspace writer for a package that
// declares the given `vitest` range.
async function workspacePackageConfig(name, vitestRange, clearMocks) {
  const root = path.join(base, name);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );
  writeJson(path.join(root, "package.json"), {
    name: `${name}-root`,
    private: true,
  });
  writeJestPackage(path.join(root, "packages/app"), "app", clearMocks, {
    vitest: vitestRange,
  });
  const packages = await discoverWorkspacePackages(root);
  const app = packages.find((pkg) => pkg.name === "app");
  assert.ok(app !== undefined, `${name}: workspace package app not found`);
  return generatePackageVitestConfig(app);
}

let base;
let v5;
let v5Cleared;
let v4;
let standalone;
let workspaceV5;
let workspaceV5Cleared;
let workspaceV4;

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-vitest5-clearmocks-")),
  );
  v5 = await migrateCatalogPackage("v5", "^5.0.0", false);
  v5Cleared = await migrateCatalogPackage("v5-cleared", "^5.0.0", true);
  v4 = await migrateCatalogPackage("v4", "^4.1.12", false);
  standalone = await migrateStandalone("standalone");
  workspaceV5 = await workspacePackageConfig("ws-v5", "^5.0.0", false);
  workspaceV5Cleared = await workspacePackageConfig(
    "ws-v5-cleared",
    "^5.0.0",
    true,
  );
  workspaceV4 = await workspacePackageConfig("ws-v4", "^4.1.12", false);
});

afterAll(() => {
  if (base !== undefined) fs.rmSync(base, { recursive: true, force: true });
});

test("vitest5-clearmocks: a Vitest 5 catalog range is what package.json gets", () => {
  assert.equal(v5.pkg.devDependencies?.vitest, "catalog:");
});

test("vitest5-clearmocks: Vitest 5 without Jest clearMocks writes clearMocks: false", () => {
  assert.ok(
    v5.config.includes("    clearMocks: false,\n"),
    `expected clearMocks: false:\n${v5.config}`,
  );
});

test("vitest5-clearmocks: Vitest 5 with Jest clearMocks: true keeps clearMocks: true", () => {
  assert.ok(
    v5Cleared.config.includes("    clearMocks: true,\n"),
    `expected clearMocks: true:\n${v5Cleared.config}`,
  );
  assert.ok(
    !v5Cleared.config.includes("clearMocks: false,"),
    `unexpected clearMocks: false:\n${v5Cleared.config}`,
  );
});

test("vitest5-clearmocks: Vitest 4 writes no clearMocks line", () => {
  assert.ok(
    !v4.config.includes("clearMocks"),
    `unexpected clearMocks:\n${v4.config}`,
  );
  assert.ok(
    !standalone.includes("clearMocks"),
    `unexpected clearMocks with the engine's own Vitest:\n${standalone}`,
  );
});

test("vitest5-clearmocks: the workspace writer writes clearMocks: false for Vitest 5", () => {
  assert.ok(
    workspaceV5.includes("    clearMocks: false,\n"),
    `expected clearMocks: false:\n${workspaceV5}`,
  );
});

test("vitest5-clearmocks: the workspace writer keeps Jest clearMocks: true for Vitest 5", () => {
  assert.ok(
    workspaceV5Cleared.includes("    clearMocks: true,\n"),
    `expected clearMocks: true:\n${workspaceV5Cleared}`,
  );
  assert.ok(
    !workspaceV5Cleared.includes("clearMocks: false,"),
    `unexpected clearMocks: false:\n${workspaceV5Cleared}`,
  );
});

test("vitest5-clearmocks: the workspace writer writes no clearMocks line for Vitest 4", () => {
  assert.ok(
    !workspaceV4.includes("clearMocks"),
    `unexpected clearMocks:\n${workspaceV4}`,
  );
});
