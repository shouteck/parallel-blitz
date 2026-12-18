import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

const base = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-mapper-mock-targets-")),
);
let repoIndex = 0;

const workerSource = `import vscode from "vscode";

export function worker() {
  return vscode.workspace;
}
`;
const workerTestSource = `import { worker } from "./worker";

test("uses the worker", () => {
  expect(worker).toBeDefined();
});
`;
const globalJestMockSource = `export default {
  workspace: {
    getConfiguration: jest.fn(() => ({ get: jest.fn() })),
  },
};
`;
const cockpitMockSource = `import { makeMock } from "./helper";

export default {
  workspace: {
    getConfiguration: jest.fn(() => ({ get: jest.fn() })),
    extra: makeMock(),
  },
};
`;
const cockpitHelperSource = `export function makeMock() {
  return jest.fn();
}
`;
const jestGlobalsMockSource = `import { jest } from "@jest/globals";

export default {
  workspace: {
    getConfiguration: jest.fn(() => ({ get: jest.fn() })),
  },
};
`;

function writeRepo(moduleNameMapper, files) {
  repoIndex += 1;
  const repo = path.join(base, `case-${repoIndex}`);
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  const packageJson = {
    name: `mapper-mock-targets-${repoIndex}`,
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: { test: "jest" },
    devDependencies: {
      jest: "29.7.0",
      typescript: "6.0.3",
    },
  };
  fs.writeFileSync(
    path.join(repo, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(repo, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }, null, 2)}\n`,
  );
  const jestConfig = {
    testEnvironment: "node",
    moduleNameMapper,
  };
  fs.writeFileSync(
    path.join(repo, "jest.config.cjs"),
    `module.exports = ${JSON.stringify(jestConfig, null, 2)};\n`,
  );
  fs.writeFileSync(path.join(repo, "src", "worker.ts"), workerSource);
  fs.writeFileSync(path.join(repo, "src", "worker.test.ts"), workerTestSource);
  for (const [relative, contents] of Object.entries(files)) {
    const absolute = path.join(repo, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents);
  }
  return repo;
}

function read(repo, relative) {
  return fs.readFileSync(path.join(repo, relative), "utf8");
}

async function expectIncluded(label, repo, target) {
  const workerBefore = read(repo, "src/worker.ts");
  const plan = await planMigration(repo);
  assert.ok(
    plan.editable.setup.includes(target),
    `${label}: expected ${target} in setup, got ${JSON.stringify(plan.editable.setup)}`,
  );
  const result = await applyDeterministic(repo, plan);
  assert.ok(
    !result.needsRepair.includes(target),
    `${label}: ${target} needs repair: ${JSON.stringify(result.needsRepair)}`,
  );
  const transformed = read(repo, target);
  assert.match(
    transformed,
    /import \{ vi \} from ["']vitest["'];/,
    `${label}: transformed mock is missing the vitest import:\n${transformed}`,
  );
  assert.ok(
    transformed.includes("vi.fn("),
    `${label}: transformed mock is missing vi.fn():\n${transformed}`,
  );
  assert.ok(
    !/\bjest\./.test(transformed),
    `${label}: transformed mock still uses jest.*:\n${transformed}`,
  );
  assert.equal(
    read(repo, "src/worker.ts"),
    workerBefore,
    `${label}: src/worker.ts changed`,
  );
  return plan;
}

async function expectExcluded(label, repo, target) {
  const before = read(repo, target);
  const workerBefore = read(repo, "src/worker.ts");
  const plan = await planMigration(repo);
  assert.ok(
    !plan.editable.setup.includes(target),
    `${label}: ${target} unexpectedly in setup ${JSON.stringify(plan.editable.setup)}`,
  );
  await applyDeterministic(repo, plan);
  assert.equal(read(repo, target), before, `${label}: ${target} changed`);
  assert.equal(
    read(repo, "src/worker.ts"),
    workerBefore,
    `${label}: src/worker.ts changed`,
  );
}

let cockpitShape;
let cockpitPlan;
let cockpitHelper;
let jestGlobalsShape;
let styleStubShape;
let productionImporterShape;

beforeAll(async () => {
  cockpitShape = writeRepo(
    { "^vscode$": "<rootDir>/src/test/mocks/vscode.ts" },
    {
      "src/test/mocks/vscode.ts": cockpitMockSource,
      "src/test/mocks/helper.ts": cockpitHelperSource,
    },
  );
});

test("mapper-mock-targets: case 1 matches the expected migration behavior", async () => {
  cockpitPlan = await expectIncluded(
    "cockpit shape",
    cockpitShape,
    "src/test/mocks/vscode.ts",
  );
});

test("mapper-mock-targets: case 2 cockpit shape", () => {
  assert.ok(
    cockpitPlan.editable.setup.includes("src/test/mocks/helper.ts"),
    `cockpit shape: expected relative helper in setup, got ${JSON.stringify(cockpitPlan.editable.setup)}`,
  );
});

test("mapper-mock-targets: case 3 cockpit shape: relative helper is transformed", () => {
  cockpitHelper = read(cockpitShape, "src/test/mocks/helper.ts");

  assert.ok(
    cockpitHelper.includes("vi.fn(") && !/\bjest\./.test(cockpitHelper),
    `cockpit shape: relative helper was not transformed:\n${cockpitHelper}`,
  );
});

test("mapper-mock-targets: case 4 matches the expected migration behavior", async () => {
  jestGlobalsShape = writeRepo(
    { "^vscode$": "<rootDir>/src/test/mocks/vscode" },
    { "src/test/mocks/vscode.ts": jestGlobalsMockSource },
  );

  await expectIncluded(
    "@jest/globals mock",
    jestGlobalsShape,
    "src/test/mocks/vscode.ts",
  );
});

test("mapper-mock-targets: case 5 matches the expected migration behavior", async () => {
  styleStubShape = writeRepo(
    { "\\.(css|less)$": "<rootDir>/test/styleStub.js" },
    { "test/styleStub.js": "export default {};\n" },
  );

  await expectExcluded("non-Jest stub", styleStubShape, "test/styleStub.js");
});

test("mapper-mock-targets: case 6 matches the expected migration behavior", async () => {
  productionImporterShape = writeRepo(
    { "^vscode$": "<rootDir>/src/test/mocks/vscode.ts" },
    {
      "src/test/mocks/vscode.ts": globalJestMockSource,
      "src/app.ts": `import vscode from "./test/mocks/vscode";

void vscode;
`,
    },
  );

  await expectExcluded(
    "non-test relative importer",
    productionImporterShape,
    "src/test/mocks/vscode.ts",
  );
});
