import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
  workspaceVitestRange,
} from "../../../dist/engine/index.js";

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function writeWorkspace(root, workspaceYaml, packages) {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), workspaceYaml);
  for (const [relative, packageJson] of Object.entries(packages)) {
    writeJson(path.join(root, relative, "package.json"), packageJson);
  }
}

function writeSiblingRangeWorkspace(root, range) {
  writeWorkspace(root, "packages:\n  - packages/*\n", {
    "packages/helpers": { name: "helpers" },
    "packages/data": { name: "data", devDependencies: { vitest: range } },
  });
  return path.join(root, "packages/helpers");
}

function writeJestPackageFiles(packageRoot) {
  fs.writeFileSync(
    path.join(packageRoot, "jest.config.js"),
    'export default { testEnvironment: "node" };\n',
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

let tempRoot;
let sibling;
let siblingHelpers;
let catalog;
let conflict;
let lowCatalog;
let lowCatalogHelpers;
let lowCatalogPlan;
let lowCatalogMigrated;
let lowCatalogConfig;
let catalogThree;
let plan;
let migrated;

beforeAll(async () => {
  tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-workspace-vitest-")),
  );

  sibling = path.join(tempRoot, "sibling");

  siblingHelpers = path.join(sibling, "packages/helpers");

  writeWorkspace(sibling, "packages:\n  - packages/*\n", {
    "packages/helpers": {
      name: "helpers",
      private: true,
      version: "0.0.0",
      type: "module",
      scripts: { test: "jest" },
      devDependencies: {
        "@types/jest": "29.5.14",
        jest: "29.7.0",
        "ts-jest": "29.1.2",
        typescript: "5.5.4",
      },
    },
    "packages/data": {
      name: "data",
      devDependencies: { vitest: "^1.6.0" },
    },
  });

  writeJestPackageFiles(siblingHelpers);
});

test("workspace-vitest-range: case 1 ^3.2.4", () => {
  assert.equal(
    workspaceVitestRange(siblingHelpers),
    "^3.2.4",
    `sibling floor range expected ^3.2.4, got ${String(workspaceVitestRange(siblingHelpers))}`,
  );
});

test("workspace-vitest-range: case 2 null", () => {
  assert.equal(
    workspaceVitestRange(sibling),
    null,
    "workspace root should not use sibling range detection",
  );
});

test("workspace-vitest-range: case 3 catalog", () => {
  catalog = path.join(tempRoot, "catalog");

  writeWorkspace(
    catalog,
    "packages:\n  - packages/*\ncatalog:\n  vitest: ^4.1.12\n",
    {
      "packages/helpers": { name: "helpers" },
      "packages/data": { name: "data" },
    },
  );

  assert.equal(
    workspaceVitestRange(path.join(catalog, "packages/helpers")),
    "catalog:",
    "default catalog vitest did not produce catalog:",
  );
});

test("workspace-vitest-range: case 4 null", () => {
  conflict = path.join(tempRoot, "conflict");

  writeWorkspace(conflict, "packages:\n  - packages/*\n", {
    "packages/helpers": { name: "helpers" },
    "packages/data": { name: "data", devDependencies: { vitest: "^1.6.0" } },
    "packages/other": { name: "other", dependencies: { vitest: "^2.0.0" } },
  });

  assert.equal(
    workspaceVitestRange(path.join(conflict, "packages/helpers")),
    null,
    "conflicting sibling ranges should return null",
  );
});

test("workspace-vitest-range: sibling ranges map to the correct Vitest ranges", () => {
  for (const [name, range, expected] of [
    ["sibling-tilde", "~2.1.0", "~3.2.4"],
    ["sibling-exact-three", "3.1.0", "3.1.0"],
    ["sibling-four", "^4.0.0", "^4.0.0"],
    ["sibling-gte-two", ">=2", "3.2.4"],
  ]) {
    const packageRoot = writeSiblingRangeWorkspace(
      path.join(tempRoot, name),
      range,
    );
    assert.equal(
      workspaceVitestRange(packageRoot),
      expected,
      `${name}: expected ${expected}, got ${String(workspaceVitestRange(packageRoot))}`,
    );
  }
});

test("workspace-vitest-range: case 6 ^3.2.4", () => {
  lowCatalog = path.join(tempRoot, "low-catalog");

  lowCatalogHelpers = path.join(lowCatalog, "packages/helpers");

  writeWorkspace(
    lowCatalog,
    "packages:\n  - packages/*\ncatalog:\n  vitest: ^1.6.0\n  '@vitest/coverage-v8': ^1.6.0\n",
    {
      "packages/helpers": {
        name: "helpers",
        private: true,
        version: "0.0.0",
        type: "module",
        scripts: { test: "jest --coverage" },
        devDependencies: {
          "@types/jest": "29.5.14",
          jest: "29.7.0",
          "ts-jest": "29.1.2",
          typescript: "5.5.4",
        },
      },
    },
  );

  writeJestPackageFiles(lowCatalogHelpers);

  assert.equal(
    workspaceVitestRange(lowCatalogHelpers),
    "^3.2.4",
    `low catalog expected ^3.2.4, got ${String(workspaceVitestRange(lowCatalogHelpers))}`,
  );
});

test("workspace-vitest-range: case 7 ^3.2.4", async () => {
  lowCatalogPlan = await planMigration(lowCatalogHelpers);

  await applyDeterministic(lowCatalogHelpers, lowCatalogPlan);

  lowCatalogMigrated = JSON.parse(
    fs.readFileSync(path.join(lowCatalogHelpers, "package.json"), "utf8"),
  );

  assert.equal(
    lowCatalogMigrated.devDependencies?.vitest,
    "^3.2.4",
    `low catalog migrated vitest expected ^3.2.4, got ${JSON.stringify(lowCatalogMigrated.devDependencies?.vitest)}`,
  );
});

test("workspace-vitest-range: case 8 ^3.2.4", () => {
  assert.equal(
    lowCatalogMigrated.devDependencies?.["@vitest/coverage-v8"],
    "^3.2.4",
    `low catalog coverage expected ^3.2.4, got ${JSON.stringify(lowCatalogMigrated.devDependencies?.["@vitest/coverage-v8"])}`,
  );
});

test("workspace-vitest-range: case 9 Vitest 3 workspace coverage config did emit all:false", () => {
  lowCatalogConfig = fs.readFileSync(
    path.join(lowCatalogHelpers, "vitest.config.mjs"),
    "utf8",
  );

  assert.ok(
    lowCatalogConfig.includes("      all: false,\n"),
    `Vitest 3 workspace coverage config did not emit all:false:\n${lowCatalogConfig}`,
  );
});

test("workspace-vitest-range: case 10 catalog", () => {
  catalogThree = path.join(tempRoot, "catalog-three");

  writeWorkspace(
    catalogThree,
    "packages:\n  - packages/*\ncatalog:\n  vitest: ^3.2.0\n",
    {
      "packages/helpers": { name: "helpers" },
    },
  );

  assert.equal(
    workspaceVitestRange(path.join(catalogThree, "packages/helpers")),
    "catalog:",
    "Vitest 3 catalog entry did not produce catalog:",
  );
});

test("workspace-vitest-range: case 11 ^3.2.4", async () => {
  plan = await planMigration(siblingHelpers);

  await applyDeterministic(siblingHelpers, plan);

  migrated = JSON.parse(
    fs.readFileSync(path.join(siblingHelpers, "package.json"), "utf8"),
  );

  assert.equal(
    migrated.devDependencies?.vitest,
    "^3.2.4",
    `migrated vitest expected ^3.2.4, got ${JSON.stringify(migrated.devDependencies?.vitest)}`,
  );
});

afterAll(() => {
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});
