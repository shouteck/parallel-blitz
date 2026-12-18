import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
  // A Node version below 22.12 keeps the engine on its own Vitest 4.
  const plan = await planMigration(root, {
    nodeBelowVitest5: "CI node-version 20",
  });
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

// Jest projects run only from the workspace root, where no workspace range
// applies, so their Vitest major comes from VITEST_VERSION. A child process
// loads the built engine with VITEST_VERSION patched to 5.0.0 and migrates a
// root-owned projects workspace; it prints the per-project config.
const engineIndex = pathToFileURL(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../dist/engine/index.js",
  ),
).href;

const PATCH_HOOKS = `export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!url.endsWith("/dist/engine/internal/apply/common.js")) return result;
  const source = String(result.source);
  const patched = source.replace(/VITEST_VERSION = "[^"]+"/, 'VITEST_VERSION = "5.0.0"');
  if (patched === source) throw new Error("VITEST_VERSION not found in common.js");
  return { ...result, source: patched };
}
`;

const MIGRATE_PROJECTS = `const { applyDeterministic, planMigration } = await import(${JSON.stringify(engineIndex)});
const root = process.argv[2];
const plan = await planMigration(root);
await applyDeterministic(root, plan);
`;

function projectsWithVitest5() {
  const root = path.join(base, "projects-v5");
  fs.mkdirSync(path.join(root, "packages/a"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );
  writeJestPackage(root, "projects-v5", false);
  fs.writeFileSync(
    path.join(root, "jest.config.js"),
    'export default { projects: ["<rootDir>/packages/a"] };\n',
  );
  writeJson(path.join(root, "packages/a/package.json"), {
    name: "a",
    private: true,
  });
  fs.writeFileSync(
    path.join(root, "packages/a/jest.config.js"),
    jestConfigSource(false),
  );
  fs.renameSync(path.join(root, "test"), path.join(root, "packages/a/test"));
  const scripts = path.join(base, "projects-v5-scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "hooks.mjs"), PATCH_HOOKS);
  fs.writeFileSync(
    path.join(scripts, "register.mjs"),
    'import { register } from "node:module";\nregister("./hooks.mjs", import.meta.url);\n',
  );
  fs.writeFileSync(path.join(scripts, "migrate.mjs"), MIGRATE_PROJECTS);
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(path.join(scripts, "register.mjs")).href,
      path.join(scripts, "migrate.mjs"),
      root,
    ],
    { encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    `projects migration failed:\n${result.stdout}\n${result.stderr}`,
  );
  return {
    pkg: JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")),
    config: fs.readFileSync(
      path.join(root, "packages/a/vitest.config.mjs"),
      "utf8",
    ),
  };
}

let base;
let projectsV5;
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
  projectsV5 = projectsWithVitest5();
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

test("vitest5-clearmocks: a Jest project config gets clearMocks: false for Vitest 5", () => {
  assert.equal(projectsV5.pkg.devDependencies?.vitest, "5.0.0");
  assert.ok(
    projectsV5.config.includes("    clearMocks: false,\n"),
    `expected clearMocks: false:\n${projectsV5.config}`,
  );
});
