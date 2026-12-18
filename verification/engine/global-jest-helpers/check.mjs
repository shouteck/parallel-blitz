import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import { planMigration } from "../../../dist/engine/index.js";

const defaultHelper = `export function spyThing(t: { run(): number }): jest.SpyInstance {
  return jest.spyOn(t, "run").mockReturnValue(1);
}
`;
let base;
let repoIndex = 0;
let addedCases;
let missingCases;

function writeRepo({
  buildScript = false,
  buildTsconfig = null,
  helperSource = defaultHelper,
  indexSource = null,
}) {
  repoIndex += 1;
  const work = path.join(base, `case-${repoIndex}`);
  fs.mkdirSync(path.join(work, "src"), { recursive: true });
  const packageJson = {
    name: `global-jest-helpers-${repoIndex}`,
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: {
      test: "jest",
      ...(buildScript ? { build: "tsc -p tsconfig.build.json" } : {}),
    },
    devDependencies: {
      "@types/jest": "29.5.14",
      jest: "29.7.0",
      "ts-jest": "29.1.2",
      typescript: "5.5.4",
    },
    jest: { testEnvironment: "node" },
  };
  fs.writeFileSync(
    path.join(work, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(work, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { types: ["jest"] } }, null, 2)}\n`,
  );
  if (buildTsconfig !== null) {
    fs.writeFileSync(
      path.join(work, "tsconfig.build.json"),
      `${JSON.stringify(buildTsconfig, null, 2)}\n`,
    );
  }
  fs.writeFileSync(
    path.join(work, "src", "a.spec.ts"),
    `import { spyThing } from "./testUtils.js";

test("uses the helper", () => {
  expect(spyThing({ run: () => 0 })).toBeDefined();
});
`,
  );
  fs.writeFileSync(path.join(work, "src", "testUtils.ts"), helperSource);
  if (indexSource !== null) {
    fs.writeFileSync(path.join(work, "src", "index.ts"), indexSource);
  }
  return work;
}

async function setupFiles(options) {
  const plan = await planMigration(writeRepo(options));
  return [...plan.editable.setup].sort();
}

beforeAll(async () => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-global-jest-helpers-")),
  );
  addedCases = [];
  missingCases = [];
  for (const [label, options] of [
    [
      "excluded by build config",
      {
        buildScript: true,
        buildTsconfig: {
          include: ["src/**/*"],
          exclude: ["src/**/*.spec.ts", "src/testUtils.ts"],
        },
      },
    ],
    ["outside build include", { buildTsconfig: { include: ["lib/**/*"] } }],
    [
      "@jest/globals helper remains accepted",
      {
        helperSource: `import { jest } from "@jest/globals";\nexport const helper = jest.fn;\n`,
      },
    ],
  ]) {
    addedCases.push([label, await setupFiles(options)]);
  }
  for (const [label, options] of [
    [
      "covered by build include",
      { buildScript: true, buildTsconfig: { include: ["src/**/*"] } },
    ],
    [
      "also imported by a non-test",
      {
        buildScript: true,
        buildTsconfig: { exclude: ["src/testUtils.ts"] },
        indexSource: `import { spyThing } from "./testUtils.js";\nvoid spyThing;\n`,
      },
    ],
    [
      "re-exported by a non-test",
      {
        buildScript: true,
        buildTsconfig: { exclude: ["src/testUtils.ts"] },
        indexSource: `export * from "./testUtils.js";\n`,
      },
    ],
    ["no build config", {}],
    [
      "helper binds its own jest",
      {
        buildScript: true,
        buildTsconfig: { exclude: ["src/testUtils.ts"] },
        helperSource: `const jest = { spyOn: () => ({ mockReturnValue: () => ({}) }) };
export const helper = true;
`,
      },
    ],
  ]) {
    missingCases.push([label, await setupFiles(options)]);
  }
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

test("global-jest-helpers: helpers outside production typechecking are added to setup", () => {
  for (const [label, files] of addedCases) {
    assert.ok(
      files.includes("src/testUtils.ts"),
      `${label}: expected helper in setup, got ${JSON.stringify(files)}`,
    );
  }
});

test("global-jest-helpers: production-covered helpers are not added to setup", () => {
  for (const [label, files] of missingCases) {
    assert.ok(
      !files.includes("src/testUtils.ts"),
      `${label}: helper unexpectedly in setup ${JSON.stringify(files)}`,
    );
  }
});
