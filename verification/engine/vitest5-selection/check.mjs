import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";
import {
  assertRuntimeNodeForVitest,
  nodeBelowVitest5,
} from "../../../dist/runner/preflight.js";
import { withKeptTypesNode } from "../../../dist/runner/undeclared.js";

// Which Vitest the migration installs: a workspace catalog or declared range
// wins, Node 18 CI pins 3.1.4, and otherwise Vitest 5.1.2 unless a Node
// version below 22.12, a vite below 6.4 or an @types/node below 22 holds the
// project on 4.1.12. Vitest 5 takes vite as a required peer, so the engine
// adds vite ^8.4.4 when the project has none.

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function writeJestPackage(root, devDependencies = {}, extra = {}) {
  writeJson(path.join(root, "package.json"), {
    name: path.basename(root),
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: { test: "jest" },
    devDependencies: {
      "@types/jest": "^29.5.14",
      jest: "^29.7.0",
      "ts-jest": "^29.1.2",
      typescript: "^5.5.4",
      ...devDependencies,
    },
    ...extra,
  });
  fs.writeFileSync(
    path.join(root, "jest.config.js"),
    'export default { testEnvironment: "node" };\n',
  );
  writeJson(path.join(root, "tsconfig.json"), {
    compilerOptions: { types: ["node", "jest"] },
  });
  fs.mkdirSync(path.join(root, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "test/example.test.ts"),
    'test("example", () => {\n  expect(true).toBe(true);\n});\n',
  );
}

async function migrate(name, devDependencies = {}, options = {}) {
  const root = path.join(base, name);
  writeJestPackage(root, devDependencies);
  const plan = await planMigration(root, options);
  await applyDeterministic(root, plan);
  return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
    .devDependencies;
}

async function migrateCatalogPackage(name, catalogVitest, options = {}) {
  const root = path.join(base, name);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, "pnpm-workspace.yaml"),
    `packages:\n  - packages/*\ncatalog:\n  vitest: ${catalogVitest}\n`,
  );
  const packageRoot = path.join(root, "packages/app");
  writeJestPackage(packageRoot);
  const plan = await planMigration(packageRoot, options);
  await applyDeterministic(packageRoot, plan);
  return JSON.parse(
    fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
  ).devDependencies;
}

// The Node fact the CLI passes to the plan, from CI node-version entries and
// the version the repository states; never from the Node running the CLI.
async function nodeFact(name, ciSpecs, extra = {}) {
  const root = path.join(base, `node-${name}`);
  writeJestPackage(root, {}, extra);
  return nodeBelowVitest5(root, ciSpecs);
}

function runtimeRefusal(root, node, version) {
  try {
    assertRuntimeNodeForVitest(root, node, version);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

let base;

beforeAll(() => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-vitest5-selection-")),
  );
});

afterAll(() => {
  if (base !== undefined) fs.rmSync(base, { recursive: true, force: true });
});

test("vitest5-selection: a workspace catalog range wins, even with Node 20", async () => {
  const deps = await migrateCatalogPackage("catalog", "^4.1.0", {
    nodeBelowVitest5: "CI node-version 20",
  });
  assert.equal(deps.vitest, "catalog:");
  assert.equal(deps.vite, undefined, "a catalog Vitest got a vite peer");
});

test("vitest5-selection: Node 18 CI pins Vitest 3.1.4", async () => {
  const deps = await migrate("node18", {}, { minCiNodeMajor: 18 });
  assert.equal(deps.vitest, "~3.1.4");
  assert.equal(deps.vite, undefined);
});

test("vitest5-selection: CI Node 20 holds Vitest 4", async () => {
  const fact = await nodeFact("ci20", ["22", "20.x"]);
  assert.equal(fact, "CI node-version 20.x");
  const deps = await migrate("node20", {}, { nodeBelowVitest5: fact });
  assert.equal(deps.vitest, "^4.1.12");
  assert.equal(deps.vite, undefined, "Vitest 4 got a vite peer");
});

test("vitest5-selection: an explicit Node 22 below 22.12 holds Vitest 4", async () => {
  assert.equal(
    await nodeFact("ci22-11", ["22.11.0"]),
    "CI node-version 22.11.0",
  );
  assert.equal(
    await nodeFact("engines22-11", [], {
      engines: { node: ">=22.0.0 <22.12" },
    }),
    "engines.node >=22.0.0 <22.12",
  );
});

test("vitest5-selection: a bare Node 22 counts as 22.12 or newer", async () => {
  assert.equal(await nodeFact("ci22", ["22", "22.x", "24"]), null);
  assert.equal(
    await nodeFact("engines22", [], {
      engines: { node: "^22.12.0 || >=24" },
    }),
    null,
  );
  const deps = await migrate("node22", {});
  assert.equal(deps.vitest, "^5.1.2");
});

test("vitest5-selection: no Node information installs Vitest 5 with its vite peer", async () => {
  assert.equal(await nodeFact("none", []), null);
  const deps = await migrate("none", {});
  assert.equal(deps.vitest, "^5.1.2");
  assert.equal(deps.vite, "^8.4.4");
  assert.deepEqual(
    Object.keys(deps),
    [...Object.keys(deps)].sort(),
    "vite was not inserted in order",
  );
});

test("vitest5-selection: vite below 6.4 holds Vitest 4", async () => {
  const deps = await migrate("vite5", { vite: "^5.4.0" });
  assert.equal(deps.vitest, "^4.1.12");
  assert.equal(deps.vite, "^5.4.0");
});

test("vitest5-selection: @types/node below 22 holds Vitest 4", async () => {
  const deps = await migrate("types-node20", { "@types/node": "^20.11.0" });
  assert.equal(deps.vitest, "^4.1.12");
  assert.equal(deps.vite, undefined);
});

test("vitest5-selection: an existing vite 6.4+ is kept and no peer is added", async () => {
  const deps = await migrate("vite7", { vite: "^7.0.0" });
  assert.equal(deps.vitest, "^5.1.2");
  assert.equal(deps.vite, "^7.0.0");
});

test("vitest5-selection: the vite peer follows the package's range prefix", async () => {
  const root = path.join(base, "exact");
  writeJestPackage(root);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  for (const name of Object.keys(manifest.devDependencies)) {
    manifest.devDependencies[name] = manifest.devDependencies[name].replace(
      /^\^/,
      "",
    );
  }
  writeJson(path.join(root, "package.json"), manifest);
  const plan = await planMigration(root);
  await applyDeterministic(root, plan);
  const deps = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  ).devDependencies;
  assert.equal(deps.vitest, "5.1.2");
  assert.equal(deps.vite, "8.4.4");
});

test("vitest5-selection: Vitest 5 on an older running Node stops in preflight", () => {
  const root = path.join(base, "runtime");
  writeJestPackage(root);
  assert.equal(
    runtimeRefusal(root, {}, "20.19.0"),
    "This project gets Vitest 5.1.2, which needs Node ^22.12.0 || ^24.0.0 || >=26.0.0; you are running Node 20.19.0.",
  );
  assert.equal(runtimeRefusal(root, {}, "22.12.0"), null);
  assert.equal(
    runtimeRefusal(root, { nodeBelowVitest5: "CI node-version 20" }, "20.19.0"),
    null,
    "a project held on Vitest 4 was refused",
  );
});

test("vitest5-selection: an undeclared @types/node 20 that the migration keeps holds Vitest 4", async () => {
  const root = path.join(base, "kept-types-node20");
  writeJestPackage(root);
  // captureUndeclared records the installed version of each undeclared
  // package Jest provided; restoreUndeclared later declares it at ^version.
  const capture = {
    versions: new Map([["@types/node", "20.12.7"]]),
    lockfile: null,
    lockfileBytes: null,
  };
  const plan = withKeptTypesNode(await planMigration(root), capture);
  assert.equal(plan.keptTypesNodeVersion, "20.12.7");
  await applyDeterministic(root, plan);
  const deps = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  ).devDependencies;
  assert.equal(deps.vitest, "^4.1.12");
  assert.equal(deps.vite, undefined);
  assert.equal(
    withKeptTypesNode(plan, { ...capture, versions: new Map() }),
    plan,
    "a capture without @types/node changed the plan",
  );
});
