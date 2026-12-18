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

// Vitest 5 truncates values interpolated into .each/.for titles at 40
// characters (taskTitleValueFormatTruncate); Jest does not. A Vitest 5 config
// for a suite with .each or .for titles sets the limit to 0 so the titles stay
// equal to Jest's. Vitest 4, or a suite without such titles, gets no line.

const LINE = "    taskTitleValueFormatTruncate: 0,\n";
const EACH_TEST = `describe.each([{ name: "a referenced audio group without renditions" }])("rejects $name", () => {
  test("throws", () => {
    expect(true).toBe(true);
  });
});
`;
const PLAIN_TEST = 'test("example", () => {\n  expect(true).toBe(true);\n});\n';

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function writeJestPackage(root, testSource, devDependencies = {}) {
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
  });
  fs.writeFileSync(
    path.join(root, "jest.config.js"),
    'export default { testEnvironment: "node" };\n',
  );
  writeJson(path.join(root, "tsconfig.json"), {
    compilerOptions: { types: ["node", "jest"] },
  });
  fs.mkdirSync(path.join(root, "test"), { recursive: true });
  fs.writeFileSync(path.join(root, "test/example.test.ts"), testSource);
}

async function migratedConfig(name, testSource, options = {}) {
  const root = path.join(base, name);
  writeJestPackage(root, testSource);
  const plan = await planMigration(root, options);
  await applyDeterministic(root, plan);
  return fs.readFileSync(path.join(root, "vitest.config.mjs"), "utf8");
}

async function workspaceConfig(name, vitestRange, testSource) {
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
  writeJestPackage(path.join(root, "packages/app"), testSource, {
    vitest: vitestRange,
  });
  const app = (await discoverWorkspacePackages(root)).find(
    (pkg) => pkg.name === "app",
  );
  assert.ok(app !== undefined, `${name}: workspace package app not found`);
  return generatePackageVitestConfig(app);
}

async function projectConfig(name, testSource) {
  const root = path.join(base, name);
  fs.mkdirSync(path.join(root, "packages/a/test"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );
  writeJestPackage(root, PLAIN_TEST);
  fs.rmSync(path.join(root, "test"), { recursive: true });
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
    'export default { testEnvironment: "node" };\n',
  );
  fs.writeFileSync(
    path.join(root, "packages/a/test/example.test.ts"),
    testSource,
  );
  const plan = await planMigration(root);
  await applyDeterministic(root, plan);
  return fs.readFileSync(
    path.join(root, "packages/a/vitest.config.mjs"),
    "utf8",
  );
}

let base;

beforeAll(() => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-vitest5-each-titles-")),
  );
});

afterAll(() => {
  if (base !== undefined) fs.rmSync(base, { recursive: true, force: true });
});

test("vitest5-each-titles: a Vitest 5 config for a suite with .each titles disables title truncation", async () => {
  const config = await migratedConfig("each", EACH_TEST);
  assert.ok(config.includes(LINE), config);
});

test("vitest5-each-titles: a tagged-template test.each counts too", async () => {
  const config = await migratedConfig(
    "tagged",
    'test.each`\n  name\n  ${"x"}\n`("row $name", () => {\n  expect(true).toBe(true);\n});\n',
  );
  assert.ok(config.includes(LINE), config);
});

test("vitest5-each-titles: no line without .each or .for titles", async () => {
  const config = await migratedConfig("plain", PLAIN_TEST);
  assert.ok(!config.includes("taskTitleValueFormatTruncate"), config);
});

test("vitest5-each-titles: no line on Vitest 4", async () => {
  const config = await migratedConfig("vitest4", EACH_TEST, {
    nodeBelowVitest5: "CI node-version 20",
  });
  assert.ok(!config.includes("taskTitleValueFormatTruncate"), config);
});

test("vitest5-each-titles: the workspace writer follows the declared Vitest major", async () => {
  const v5 = await workspaceConfig("ws-v5", "^5.1.2", EACH_TEST);
  assert.ok(v5.includes(LINE), v5);
  const v5Plain = await workspaceConfig("ws-v5-plain", "^5.1.2", PLAIN_TEST);
  assert.ok(!v5Plain.includes("taskTitleValueFormatTruncate"), v5Plain);
  const v4 = await workspaceConfig("ws-v4", "^4.1.12", EACH_TEST);
  assert.ok(!v4.includes("taskTitleValueFormatTruncate"), v4);
});

test("vitest5-each-titles: a Jest project config with .each titles gets the line", async () => {
  const each = await projectConfig("project-each", EACH_TEST);
  assert.ok(each.includes(LINE), each);
  const plain = await projectConfig("project-plain", PLAIN_TEST);
  assert.ok(!plain.includes("taskTitleValueFormatTruncate"), plain);
});
